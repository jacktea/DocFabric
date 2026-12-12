import { FixtureAssetService } from "../fixtures/services/assetServiceFixture.ts";
import { loadDemoServices } from "../services/demoServices.ts";
import { FixtureSnippetService } from "../fixtures/services/snippetServiceFixture.ts";
// P2-T097：管理端「复用内容选择器」与 Document / FAQ / Snippet 三类编辑器接入单测。
// 覆盖：默认可编辑副本、已批准优先与草稿回退、严格同语种不回退、关联引用未批准置灰、
// 归档与自身排除、FAQ 仅副本与受限块预警降级、画布/面板解绑与单步 Undo、只读禁用与无占位残余。

import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import {
  analyzeSnippetSchemaCompatibility,
  createFaqEditorExtensions,
  editorExtensions,
  editorStatePlugins,
  planSnippetCopyInsertTransaction,
  planSnippetDetachTransaction,
  prepareSnippetCopyNodes,
  toKdocInput,
} from "@docfabric/kdoc-editor/core";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";

import { type SnippetBody } from "../services/snippetService.ts";
import {
  canInsertAsLinkedRef,
  filterSnippetPickerCandidates,
  formatDegradedKinds,
  loadSnippetPickerCandidates,
  resolveInsertModeForCandidate,
} from "../components/snippets/snippetPickerModel.ts";
import {
  buildSnippetEditorUrl,
  createPreviewHost,
} from "../editor/previewHost.ts";

await loadDemoServices();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

const fullSchema = getSchema(editorExtensions);
const faqSchema = getSchema(createFaqEditorExtensions());

test("SnippetPickerModel: prefers approved revision over dirty draft, falls back to draft when unapproved, and enforces strict locale isolation", async () => {
  const service = new FixtureSnippetService();

  // zh-CN 加载全部非归档片段
  const zhCandidates = await loadSnippetPickerCandidates({
    projectId: "project-airplm",
    locale: "zh-CN",
    snippetService: service,
  });

  // 1. 已批准片段（有未提交草稿修改的 snp-sdk-install）：可编辑副本优先采用最新已批准修订 #2，而非未审草稿
  const sdk = zhCandidates.find(
    (c) => c.snippet.snippetId === "snp-sdk-install",
  );
  assert.ok(sdk, "snp-sdk-install should be listed");
  assert.equal(sdk.availability, "approved");
  assert.equal(sdk.approvedRevision, 2);
  assert.equal(sdk.copySource, "approved");
  assert.equal(sdk.selectable, true);
  assert.doesNotMatch(
    JSON.stringify(sdk.copyBody),
    /草稿补充：v3 CLI/,
    "approved-first copy must use latest approved revision rather than dirty draft",
  );

  // 2. 纯草稿态未批准片段（snp-cad-naming）：自动回退当前语种草稿，且不可作为关联引用
  const cad = zhCandidates.find(
    (c) => c.snippet.snippetId === "snp-cad-naming",
  );
  assert.ok(cad, "snp-cad-naming should be listed");
  assert.equal(cad.availability, "draft");
  assert.equal(cad.approvedRevision, null);
  assert.equal(cad.copySource, "draft");
  assert.equal(cad.selectable, true);
  assert.match(JSON.stringify(cad.copyBody), /CAD\/PLM 格式转换指引/);

  // 关联引用门禁：未批准片段禁用关联引用并回落到可编辑副本
  assert.equal(canInsertAsLinkedRef(sdk, true), true);
  assert.equal(resolveInsertModeForCandidate(sdk, "ref", true), "ref");
  assert.equal(resolveInsertModeForCandidate(sdk, "copy", true), "copy");
  assert.equal(canInsertAsLinkedRef(cad, true), false);
  assert.equal(resolveInsertModeForCandidate(cad, "ref", true), "copy");

  // FAQ 宿主（allowLinkedRef = false）即使面对已批准片段也仅允许副本模式
  assert.equal(canInsertAsLinkedRef(sdk, false), false);
  assert.equal(resolveInsertModeForCandidate(sdk, "ref", false), "copy");

  // 3. 严格语种匹配：en-US 下只有 zh-CN 内容的片段不得静默回退到 zh-CN 正文
  const enCandidates = await loadSnippetPickerCandidates({
    projectId: "project-airplm",
    locale: "en-US",
    snippetService: service,
  });
  assert.ok(enCandidates.length > 0);
  for (const item of enCandidates) {
    assert.equal(item.availability, "missing_locale");
    assert.equal(item.selectable, false);
    assert.equal(item.copyBody, null);
    assert.equal(item.unavailableReason, "当前语言暂无内容");
    assert.equal(canInsertAsLinkedRef(item, true), false);
  }
});

test("SnippetPickerModel: excludes archived snippets and self excludeSnippetId, and filters by search and status", async () => {
  const service = new FixtureSnippetService();
  // 归档 snp-sla-table
  await service.archiveSnippet(
    "snp-sla-table",
    '"snp-etag-snp-sla-table-active"',
  );

  // 传入 excludeSnippetId="snp-security-disclaimer"（Snippet 编辑器排除自身场景）
  const candidates = await loadSnippetPickerCandidates({
    projectId: "project-airplm",
    locale: "zh-CN",
    snippetService: service,
    excludeSnippetId: "snp-security-disclaimer",
  });

  assert.equal(
    candidates.some((c) => c.snippet.snippetId === "snp-sla-table"),
    false,
    "archived snippet must not appear in picker candidates",
  );
  assert.equal(
    candidates.some((c) => c.snippet.snippetId === "snp-security-disclaimer"),
    false,
    "current self snippetId must be excluded in Snippet editor",
  );

  // 搜索与状态筛选
  const byId = filterSnippetPickerCandidates(candidates, {
    search: "snp-oauth2",
    status: "all",
  });
  assert.equal(byId.length, 1);
  assert.equal(byId[0].snippet.snippetId, "snp-oauth2-token");

  const approvedOnly = filterSnippetPickerCandidates(candidates, {
    search: "",
    status: "approved",
  });
  assert.ok(approvedOnly.every((c) => c.availability === "approved"));
  assert.equal(
    approvedOnly.some((c) => c.snippet.snippetId === "snp-cad-naming"),
    false,
  );

  const draftOnly = filterSnippetPickerCandidates(candidates, {
    search: "",
    status: "draft",
  });
  assert.equal(draftOnly.length, 1);
  assert.equal(draftOnly[0].snippet.snippetId, "snp-cad-naming");
});

test("FAQ restricted schema: detects degradedKinds ahead of insert and emits FAQ-valid copy without snippetRef", () => {
  const complexSnippetBody: SnippetBody = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "details",
        id: "src-det-1",
        attrs: { summary: "展开前提条件" },
        content: [
          {
            type: "paragraph",
            id: "src-det-p",
            content: [{ type: "text", text: "须具备管理员角色。" }],
          },
        ],
      },
      {
        type: "snippetRef",
        id: "src-nested-snp",
        attrs: { snippetId: "snp-oauth2-token", revision: 1 },
      },
      {
        type: "apiRef",
        id: "src-api-1",
        attrs: { apiDefinitionId: "api-1", operationId: "getUsers" },
      },
    ],
  } as unknown as SnippetBody;

  const compat = analyzeSnippetSchemaCompatibility(
    faqSchema,
    complexSnippetBody,
  );
  assert.equal(compat.valid, true);
  assert.equal(compat.compatible, false);
  assert.deepEqual(compat.degradedKinds.sort(), [
    "apiRef",
    "details",
    "snippetRef",
  ]);
  assert.match(formatDegradedKinds(compat.degradedKinds), /折叠块/);
  assert.match(formatDegradedKinds(compat.degradedKinds), /关联引用/);

  const prepared = prepareSnippetCopyNodes(
    faqSchema,
    complexSnippetBody,
    new Set(),
  );
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const kdocOut = tiptapToKdoc(
    toKdocInput({
      type: "doc",
      content: prepared.nodes.map((n) => n.toJSON()),
    }),
  );
  assert.equal(kdocOut.ok, true);
  if (!kdocOut.ok) return;
  const serialized = JSON.stringify(kdocOut.value);
  assert.doesNotMatch(serialized, /"type":"snippetRef"/);
  assert.doesNotMatch(serialized, /"type":"details"/);
  assert.doesNotMatch(serialized, /"type":"apiRef"/);
  assert.match(serialized, /展开前提条件/);
  assert.match(serialized, /须具备管理员角色/);
});

test("Document & Snippet detach transaction: expands archived/active snippetRef into editable copy with single-step undo", async () => {
  const service = new FixtureSnippetService();
  // 即使源片段已归档，文档内既有引用仍可读取对应精确修订并原地解绑
  await service.archiveSnippet(
    "snp-sla-table",
    '"snp-etag-snp-sla-table-active"',
  );
  const rev = await service.getSnippetRevision("snp-sla-table", "zh-CN", 2);
  assert.ok(rev, "archived snippet immutable revision #2 remains readable");

  const initialDoc = fullSchema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "doc-p-1" },
        content: [{ type: "text", text: "前置段落" }],
      },
      {
        type: "snippetRef",
        attrs: {
          id: "blk-ref-sla",
          snippetId: "snp-sla-table",
          revision: 2,
        },
      },
    ],
  });
  let state = EditorState.create({
    doc: initialDoc,
    plugins: editorStatePlugins(),
  });

  // 1. 解绑替换
  const detached = planSnippetDetachTransaction(state, "blk-ref-sla", rev.body);
  assert.ok(detached.tr, "detach transaction should be planned");
  assert.equal(detached.result.inserted, true);
  state = state.apply(detached.tr);
  assert.doesNotMatch(
    JSON.stringify(state.doc.toJSON()),
    /"type":"snippetRef"/,
    "snippetRef must be replaced with editable blocks after detach",
  );
  assert.match(JSON.stringify(state.doc.toJSON()), /SLA 基线 v2/);

  // 2. 再次插入副本：块 ID 绝不与既有块冲突
  const copyInsert = planSnippetCopyInsertTransaction(
    state,
    state.doc.content.size - 1,
    rev.body,
    true,
  );
  assert.ok(copyInsert.tr);
  const afterSecondInsert = state.apply(copyInsert.tr);
  const collectedIds: string[] = [];
  afterSecondInsert.doc.descendants((node) => {
    if (typeof node.attrs?.id === "string") {
      collectedIds.push(node.attrs.id);
    }
    return true;
  });
  assert.equal(
    new Set(collectedIds).size,
    collectedIds.length,
    "all block IDs must remain globally unique across repeated copy insertions",
  );

  // 3. 单步撤销恢复原 snippetRef
  const undone = undo(state, (tr) => {
    state = state.apply(tr);
  });
  assert.equal(undone, true);
  const restoredJson = JSON.stringify(state.doc.toJSON());
  assert.match(restoredJson, /"type":"snippetRef"/);
  assert.match(restoredJson, /"id":"blk-ref-sla"/);
  assert.match(restoredJson, /"snippetId":"snp-sla-table"/);
});

test("previewHost & buildSnippetEditorUrl: resolves snippet names and generates deep links", async () => {
  const snippetService = new FixtureSnippetService();
  const assetService = new FixtureAssetService();
  const host = createPreviewHost({
    locale: "zh-CN",
    projectId: "project-airplm",
    assetService,
    snippetService,
  });

  assert.equal(
    await host.snippets.getSnippetName?.("snp-security-disclaimer"),
    "企业安全与合规提示",
  );
  assert.equal(await host.snippets.getSnippetName?.("snp-not-exists"), null);

  assert.equal(
    buildSnippetEditorUrl({
      projectId: "project-airplm",
      snippetId: "snp-sdk-install",
      locale: "zh-CN",
      demo: true,
    }),
    "#/projects/project-airplm/snippets?snippetId=snp-sdk-install&locale=zh-CN&demo=fixture",
  );
  assert.equal(
    buildSnippetEditorUrl({
      projectId: "project-airplm",
      snippetId: "snp-sdk-install",
      locale: "en-US",
      demo: false,
    }),
    "#/projects/project-airplm/snippets?snippetId=snp-sdk-install&locale=en-US",
  );
});

test("Three editors & SnippetPickerModal wiring contracts: removes pickSnippetRef placeholder, preserves FAQ_ANSWER_RESTRICTION, wires detach/open & Snippet previewHost", () => {
  const docSrc = readSrc("components/editor/DocumentEditor.tsx");
  const faqSrc = readSrc("components/faqs/FaqEditorView.tsx");
  const snippetSrc = readSrc("components/snippets/SnippetEditorView.tsx");
  const pickerSrc = readSrc("components/snippets/SnippetPickerModal.tsx");

  // DocumentEditor: no placeholder, modal wired, panel detach + open wired, read-only guarded
  assert.doesNotMatch(
    docSrc,
    /pickSnippetRef/,
    "DocumentEditor must remove pickSnippetRef() placeholder",
  );
  assert.match(docSrc, /<SnippetPickerModal\b/);
  assert.match(docSrc, /snippetPickerOpen && !disabled && !previewMode/);
  assert.match(docSrc, /onDetachSnippetRef:/);
  assert.match(docSrc, /onOpenSnippet:/);
  assert.match(docSrc, /data-testid=\{`snippet-detach-\$\{ref\.blockId\}`\}/);
  assert.match(docSrc, /data-testid=\{`snippet-open-\$\{ref\.blockId\}`\}/);
  assert.match(
    docSrc,
    /s\.writable &&[\s\S]*?!previewMode &&[\s\S]*?ref\?\.kind === "snippetRef"/,
  );

  // FaqEditorView: FAQ_INSERT_KINDS includes snippetRef copy trigger, FAQ_ANSWER_RESTRICTION preserved, allowLinkedRef={false}
  assert.match(faqSrc, /\["snippetRef",\s*"复用内容 \(Snippet\)"\]/);
  assert.match(faqSrc, /FAQ_ANSWER_RESTRICTION/);
  assert.match(
    faqSrc,
    /支持文档同款内容块与插入复用内容（可编辑副本）；暂不支持关联引用、文档摘录与\s+API 引用。/,
  );
  assert.match(faqSrc, /<SnippetPickerModal\b[\s\S]*?allowLinkedRef=\{false\}/);
  assert.match(
    faqSrc,
    /analyzeSnippetSchemaCompatibility\(faqSchema,\s*body\)/,
  );
  assert.match(faqSrc, /snippetPickerOpen && writable && !previewMode/);

  // SnippetEditorView: SNIPPET_INSERT_KINDS restores snippetRef, excludeSnippetId={snippetId}, real previewHost on both surface & preview
  assert.match(snippetSrc, /const SNIPPET_INSERT_KINDS = insertKinds;/);
  assert.match(
    snippetSrc,
    /<SnippetPickerModal\b[\s\S]*?excludeSnippetId=\{snippetId\}/,
  );
  assert.doesNotMatch(
    snippetSrc,
    /const previewHost = useRef\(null\);/,
    "SnippetEditorSurface must not retain null previewHost stub",
  );
  assert.match(
    snippetSrc,
    /<SnippetBodyPreview[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(
    snippetSrc,
    /<SnippetEditorSurface[\s\S]*?previewHost=\{previewHost\}/,
  );
  assert.match(snippetSrc, /snippetPickerOpen && writable && !previewMode/);

  // SnippetPickerModal UI contracts
  assert.match(pickerSrc, /插入为可编辑内容/);
  assert.match(pickerSrc, /作为关联引用插入/);
  assert.match(
    pickerSrc,
    /该片段在当前语言尚未有已批准修订，仅支持插入为可编辑内容/,
  );
  assert.match(pickerSrc, /FAQ 仅支持以可编辑副本插入/);
  assert.match(pickerSrc, /ArrowDown/);
  assert.match(pickerSrc, /ArrowUp/);
});
