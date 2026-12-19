package markdown_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
)

func buildTestZip(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip Create(%q): %v", name, err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatalf("zip Write(%q): %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip Close: %v", err)
	}
	return buf.Bytes()
}

func assertValidKDoc(t *testing.T, body map[string]any) {
	t.Helper()
	// Marshal & unmarshal to ensure exact JSON round-trip matches kdoc.Validate.
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("json.Marshal(body): %v", err)
	}
	var docAny any
	if err := json.Unmarshal(raw, &docAny); err != nil {
		t.Fatalf("json.Unmarshal(body): %v", err)
	}
	verdict, issues := kdoc.NewFormal().Validate(docAny)
	if verdict != kdoc.VerdictValid {
		t.Fatalf("kdoc.Validate failed: %+v\nbody=%s", issues, string(raw))
	}
}

func hasImportWarning(warnings []coreapi.ImportWarning, code coreapi.ImportWarningCode) bool {
	for _, w := range warnings {
		if w.Code == code {
			return true
		}
	}
	return false
}

func hasBlockingCode(errs []coreapi.ImportBlockingError, code coreapi.ImportBlockingCode) bool {
	for _, e := range errs {
		if e.Code == code {
			return true
		}
	}
	return false
}

func collectImageAssetIDs(node any) []string {
	var ids []string
	var walk func(any)
	walk = func(v any) {
		m, ok := v.(map[string]any)
		if !ok {
			return
		}
		if m["type"] == "image" {
			if attrs, ok := m["attrs"].(map[string]any); ok {
				if id, ok := attrs["assetId"].(string); ok {
					ids = append(ids, id)
				}
			}
		}
		if content, ok := m["content"].([]any); ok {
			for _, ch := range content {
				walk(ch)
			}
		}
	}
	walk(node)
	return ids
}

func TestParseSingleMarkdownFrontmatterAlertsMathImagesAndHTMLStrip(t *testing.T) {
	t.Parallel()

	src := `---
title: Frontmatter Title
author: alice
---

# Body Heading

> [!NOTE]
> Informational callout body.

> [!CAUTION]
> Danger alert body.

Inline math $a^2 + b^2 = c^2$ and currency $10 stay safe.

$$ E = mc^2 $$
After single-line math.

$$
\frac{x^2 + 1}{y}
$$

![LocalPic](./images/arch.png)

![ExtPic](https://cdn.example.org/pic.png)

<script>alert('xss')</script>
<div class="box">Stripped HTML text</div>

Literal ` + "`<script>safe</script>`" + ` and [bad](javascript:alert(1)).

- [x] Done task
- [ ] Open task

| Col A | Col B |
| --- | --- |
| line1<br>line2 | ==highlighted== |
`

	res, err := markdown.Parse([]byte(src), markdown.ParseOptions{FileName: "guide.md"})
	if err != nil {
		t.Fatalf("markdown.Parse err: %v", err)
	}
	assertValidKDoc(t, res.Body)

	if res.SuggestedTitle != "Frontmatter Title" {
		t.Fatalf("expected Frontmatter Title, got %q", res.SuggestedTitle)
	}
	for _, code := range []coreapi.ImportWarningCode{
		coreapi.ImportWarningFrontMatterRemoved,
		coreapi.ImportWarningHTMLStripped,
		coreapi.ImportWarningImageUnavailable, // standalone .md local relative image lacks bytes
	} {
		if !hasImportWarning(res.Warnings, code) {
			t.Fatalf("expected warning %q in %+v", code, res.Warnings)
		}
	}

	var jsonBuf bytes.Buffer
	enc := json.NewEncoder(&jsonBuf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(res.Body)
	jsonStr := jsonBuf.String()
	if strings.Contains(jsonStr, "alert('xss')") || strings.Contains(jsonStr, "javascript:alert") {
		t.Fatalf("raw XSS payload survived stripping: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `<script>safe</script>`) {
		t.Fatalf("literal inline code text should remain preserved: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `"kind":"info"`) || !strings.Contains(jsonStr, `"kind":"danger"`) {
		t.Fatalf("expected GFM alerts mapped to callout info/danger: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `"type":"mathBlock"`) || !strings.Contains(jsonStr, `E = mc^2`) || !strings.Contains(jsonStr, `\frac{x^2 + 1}{y}`) || !strings.Contains(jsonStr, `"type":"inlineMath"`) {
		t.Fatalf("expected mathBlock and inlineMath nodes: %s", jsonStr)
	}
	if !strings.Contains(jsonStr, `After single-line math.`) {
		t.Fatalf("expected paragraph after single-line mathBlock: %s", jsonStr)
	}
	if _, err := transfer.ToCoreAPIKDoc(res.Body); err != nil {
		t.Fatalf("ToCoreAPIKDoc err: %v", err)
	}
	if !strings.Contains(jsonStr, `"type":"highlight"`) {
		t.Fatalf("expected ==highlight== mark: %s", jsonStr)
	}

	// Verify image.attrs.assetId matches ImportImageRef.PlaceholderAssetId.
	if len(res.Images) != 2 {
		t.Fatalf("expected 2 image placeholders (local + external), got %d: %+v", len(res.Images), res.Images)
	}
	bodyAssetIDs := collectImageAssetIDs(res.Body)
	if len(bodyAssetIDs) != 2 {
		t.Fatalf("expected 2 image blocks in body, got %v", bodyAssetIDs)
	}
	for i, ref := range res.Images {
		if ref.PlaceholderAssetId == "" || bodyAssetIDs[i] != ref.PlaceholderAssetId {
			t.Fatalf("image placeholder mismatch at %d: body=%q ref=%+v", i, bodyAssetIDs[i], ref)
		}
		if ref.ResolvedAssetId.IsSpecified() && !ref.ResolvedAssetId.IsNull() {
			t.Fatalf("preview resolvedAssetId must be null: %+v", ref.ResolvedAssetId)
		}
	}
}

func TestValidateKDocRejectsDuplicateBlockIDs(t *testing.T) {
	t.Parallel()

	dupDoc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "dup-1", "content": []any{map[string]any{"type": "text", "text": "A"}}},
			map[string]any{"type": "paragraph", "id": "dup-1", "content": []any{map[string]any{"type": "text", "text": "B"}}},
		},
	}
	if err := transfer.ValidateKDocBody(dupDoc); err == nil {
		t.Fatalf("expected ValidateKDocBody to reject duplicate blockId")
	}
}

func TestRoundTripSingleMarkdownAndSpaceZip(t *testing.T) {
	t.Parallel()

	// 1. Single-document round-trip from rich-document.json
	rich := loadRichDocumentFixture(t)
	singleBundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-rich",
		Locale:     "zh-CN",
		Title:      "Rich Document",
		Body:       rich,
	}, testAssetResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	singleExport, err := markdown.ExportSingleDocument(singleBundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	// ExportSingleDocument produces a ZIP when images are present.
	arch, err := markdown.ParseArchive(singleExport.Data, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(singleExport): %v", err)
	}
	if arch.State != coreapi.ImportArchiveStateReady || arch.DocumentCount != 1 {
		t.Fatalf("expected ready archive with 1 doc, got state=%s docs=%d blocking=%+v", arch.State, arch.DocumentCount, arch.BlockingErrors)
	}
	if len(arch.Images) != 2 || len(arch.ImageBytes) != 2 {
		t.Fatalf("expected 2 embedded local images preserved in round-trip, got images=%d bytes=%d", len(arch.Images), len(arch.ImageBytes))
	}
	assertValidKDoc(t, arch.OrderedDocs[0].Parsed.Body)

	// 2. Whole-Space symmetric ZIP round-trip (container doc + child + folder + documentLink + assets)
	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde}
	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:   assetID,
				Filename:  "arch.png",
				MediaType: "image/png",
				ByteSize:  int64(len(pngBytes)),
				Data:      pngBytes,
			}, nil
		},
	}

	guideBody := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h-guide", "attrs": map[string]any{"level": float64(1)}, "content": []any{map[string]any{"type": "text", "text": "Guide Overview"}}},
			map[string]any{"type": "paragraph", "id": "p-link", "content": []any{
				map[string]any{"type": "text", "text": "See Setup", "marks": []any{
					map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-1", "documentId": "doc-setup", "blockId": "h-prereq"}},
				}},
			}},
			map[string]any{"type": "image", "id": "img-1", "attrs": map[string]any{"assetId": "asset-arch", "altText": "Architecture"}},
		},
	}
	setupBody := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h-prereq", "attrs": map[string]any{"level": float64(2)}, "content": []any{map[string]any{"type": "text", "text": "Prerequisites"}}},
		},
	}
	lessonBody := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h-l1", "attrs": map[string]any{"level": float64(1)}, "content": []any{map[string]any{"type": "text", "text": "Lesson 1"}}},
		},
	}

	spaceBundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-rt",
		SpaceName:   "Manual",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeLatestDraft,
		Roots: []*transfer.TreeNodeInput{
			{
				ID: "doc-guide", Kind: transfer.NodeKindDocument, Title: "Guide", Position: 1, Readable: true, HasLocale: true,
				Content: &transfer.DocumentContent{DocumentID: "doc-guide", Locale: "zh-CN", Title: "Guide", Body: guideBody},
				Children: []*transfer.TreeNodeInput{
					{
						ID: "doc-setup", Kind: transfer.NodeKindDocument, Title: "Setup", Position: 1, Readable: true, HasLocale: true,
						Content: &transfer.DocumentContent{DocumentID: "doc-setup", Locale: "zh-CN", Title: "Setup", Body: setupBody},
					},
				},
			},
			{
				ID: "fld-tut", Kind: transfer.NodeKindFolder, Title: "Tutorials", Position: 2,
				Children: []*transfer.TreeNodeInput{
					{
						ID: "doc-l1", Kind: transfer.NodeKindDocument, Title: "Lesson 1", Position: 1, Readable: true, HasLocale: true,
						Content: &transfer.DocumentContent{DocumentID: "doc-l1", Locale: "zh-CN", Title: "Lesson 1", Body: lessonBody},
					},
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}
	spaceZip, err := markdown.ExportSpaceZip(spaceBundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSpaceZip: %v", err)
	}

	reimported, err := markdown.ParseArchive(spaceZip.Data, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(spaceZip): %v", err)
	}
	if reimported.State != coreapi.ImportArchiveStateReady {
		t.Fatalf("expected ready archive, got %s (%+v)", reimported.State, reimported.BlockingErrors)
	}
	if reimported.DocumentCount != 3 || reimported.FolderCount != 1 || reimported.ImageCount != 1 {
		t.Fatalf("unexpected counts docs=%d folders=%d imgs=%d", reimported.DocumentCount, reimported.FolderCount, reimported.ImageCount)
	}
	if reimported.LinkStats.Resolved != 1 || reimported.LinkStats.Unresolved != 0 {
		t.Fatalf("expected 1 resolved link, got %+v", reimported.LinkStats)
	}

	// Verify symmetric folding and preserved Position order: Guide (pos=1) before Tutorials (pos=2),
	// and Guide/Setup.md keeps filename title "Setup" instead of its "## Prerequisites" heading.
	if len(reimported.Tree) != 2 || reimported.Tree[0].Path != "Guide" || reimported.Tree[1].Path != "Tutorials" {
		t.Fatalf("expected Tree order [Guide, Tutorials], got %+v", reimported.Tree)
	}
	guideNode := reimported.Tree[0]
	tutorialsNode := reimported.Tree[1]
	if guideNode.Kind != coreapi.SpaceNodeKindDocument || !guideNode.DirectoryFolded || len(guideNode.Children) != 1 {
		t.Fatalf("Guide node not folded symmetrically: %+v", guideNode)
	}
	if guideNode.Title != "Guide Overview" {
		t.Fatalf("expected Guide title 'Guide Overview', got %q", guideNode.Title)
	}
	if guideNode.Children[0].Path != "Guide/Setup.md" || guideNode.Children[0].Depth != 2 || guideNode.Children[0].Title != "Setup" {
		t.Fatalf("unexpected Guide child: %+v", guideNode.Children[0])
	}
	if tutorialsNode.Kind != coreapi.SpaceNodeKindFolder || tutorialsNode.DirectoryFolded || len(tutorialsNode.Children) != 1 {
		t.Fatalf("Tutorials folder mismatch: %+v", tutorialsNode)
	}

	// Verify documentLink mark in Guide points to Setup's placeholderDocID + heading blockId.
	guideParsed := reimported.Documents[guideNode.PlaceholderDocID]
	setupPlaceholderID := guideNode.Children[0].PlaceholderDocID
	guideJSON, _ := json.Marshal(guideParsed.Parsed.Body)
	if !strings.Contains(string(guideJSON), `"type":"documentLink"`) || !strings.Contains(string(guideJSON), setupPlaceholderID) {
		t.Fatalf("expected documentLink targeting %q in Guide body: %s", setupPlaceholderID, string(guideJSON))
	}

	// Verify ArchiveImportPreview contract helper shape.
	jobID := "trj_preview_1"
	exp := time.Now().Add(time.Hour)
	preview := reimported.ToArchiveImportPreview(&jobID, &exp)
	if preview.State != coreapi.ImportArchiveStateReady || preview.PreviewJobId.IsNull() || preview.ExpiresAt.IsNull() {
		t.Fatalf("invalid ArchiveImportPreview ready shape: %+v", preview)
	}
}

func TestZipSecurityDefensesDepthAndLinkDegradation(t *testing.T) {
	t.Parallel()

	// 1. Path traversal (..) and absolute path
	traversalZip := buildTestZip(t, map[string]string{
		"../../etc/passwd.md": "# evil",
		"/abs/root.md":        "# evil2",
		"ok.md":               "# ok",
	})
	travRes, err := markdown.ParseArchive(traversalZip, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(traversal): %v", err)
	}
	if travRes.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(travRes.BlockingErrors, coreapi.ImportBlockingCodeImportArchiveUnsafe) {
		t.Fatalf("expected IMPORT_ARCHIVE_UNSAFE, got state=%s errs=%+v", travRes.State, travRes.BlockingErrors)
	}

	// 2. ZIP Bomb (1 MB repetitive zeros -> tiny compressed size -> expansion ratio > 20:1)
	bombBytes := buildTestZip(t, map[string]string{
		"bomb.md": strings.Repeat("A", 1024*1024),
	})
	bombRes, err := markdown.ParseArchive(bombBytes, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(bomb): %v", err)
	}
	if bombRes.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(bombRes.BlockingErrors, coreapi.ImportBlockingCodeImportArchiveUnsafe) {
		t.Fatalf("expected IMPORT_ARCHIVE_UNSAFE for zip bomb, got state=%s errs=%+v", bombRes.State, bombRes.BlockingErrors)
	}

	// 3. Uncompressed size limit -> IMPORT_PAYLOAD_TOO_LARGE
	tooLargeRes, err := markdown.ParseArchive(buildTestZip(t, map[string]string{
		"big.md": strings.Repeat("hello world ", 200),
	}), markdown.ArchiveParseOptions{MaxUncompressedBytes: 512})
	if err != nil {
		t.Fatalf("ParseArchive(tooLarge): %v", err)
	}
	if tooLargeRes.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(tooLargeRes.BlockingErrors, coreapi.ImportBlockingCodeImportPayloadTooLarge) {
		t.Fatalf("expected IMPORT_PAYLOAD_TOO_LARGE, got state=%s errs=%+v", tooLargeRes.State, tooLargeRes.BlockingErrors)
	}

	// 4. File count > MaxFiles -> IMPORT_ARCHIVE_UNSAFE
	manyFilesRes, err := markdown.ParseArchive(buildTestZip(t, map[string]string{
		"a.md": "# A", "b.md": "# B", "c.md": "# C",
	}), markdown.ArchiveParseOptions{MaxFiles: 2})
	if err != nil {
		t.Fatalf("ParseArchive(maxFiles): %v", err)
	}
	if manyFilesRes.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(manyFilesRes.BlockingErrors, coreapi.ImportBlockingCodeImportArchiveUnsafe) {
		t.Fatalf("expected IMPORT_ARCHIVE_UNSAFE for file limit, got %+v", manyFilesRes.BlockingErrors)
	}

	// 5. 11-layer tree depth exceeded (10 folders + 1 file = depth 11)
	deepZip := buildTestZip(t, map[string]string{
		"d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/leaf.md": "# Too Deep",
	})
	deepRes, err := markdown.ParseArchive(deepZip, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(deep): %v", err)
	}
	if deepRes.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(deepRes.BlockingErrors, coreapi.ImportBlockingCodeImportTreeDepthExceeded) {
		t.Fatalf("expected IMPORT_TREE_DEPTH_EXCEEDED, got state=%s errs=%+v", deepRes.State, deepRes.BlockingErrors)
	}
	blockedPreview := deepRes.ToArchiveImportPreview(nil, nil)
	if blockedPreview.State != coreapi.ImportArchiveStateBlocked || !blockedPreview.PreviewJobId.IsNull() || !blockedPreview.ExpiresAt.IsNull() || len(blockedPreview.BlockingErrors) == 0 {
		t.Fatalf("invalid blocked ArchiveImportPreview shape: %+v", blockedPreview)
	}

	// Also verify ParentDepth contributes to total depth check (ParentDepth=5 + 6 levels = 11 -> blocked).
	parentDeepZip := buildTestZip(t, map[string]string{
		"a/b/c/d/e/leaf.md": "# Deep With Parent",
	})
	parentDeepRes, err := markdown.ParseArchive(parentDeepZip, markdown.ArchiveParseOptions{ParentDepth: 5})
	if err != nil {
		t.Fatalf("ParseArchive(parentDeep): %v", err)
	}
	if parentDeepRes.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(parentDeepRes.BlockingErrors, coreapi.ImportBlockingCodeImportTreeDepthExceeded) {
		t.Fatalf("expected IMPORT_TREE_DEPTH_EXCEEDED with ParentDepth=5, got state=%s errs=%+v", parentDeepRes.State, parentDeepRes.BlockingErrors)
	}

	// 6. System files ignored, empty folder skipped, dangling/outside relative links degraded
	mixedZip := buildTestZip(t, map[string]string{
		"__MACOSX/._doc.md": "binaryjunk",
		".DS_Store":         "junk",
		"empty-dir/":        "",
		"docs/readme.md":    "# Index\n\n[Missing](./nope.md) and [Escape](../../outside.md)",
		"docs/child.md":     "# Child",
	})
	mixedRes, err := markdown.ParseArchive(mixedZip, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(mixed): %v", err)
	}
	if mixedRes.State != coreapi.ImportArchiveStateReady {
		t.Fatalf("expected ready archive, got %+v", mixedRes.BlockingErrors)
	}
	if !hasImportWarning(mixedRes.Warnings, coreapi.ImportWarningSystemFileIgnored) {
		t.Fatalf("expected system_file_ignored warning")
	}
	if !hasImportWarning(mixedRes.Warnings, coreapi.ImportWarningLinkTargetUnresolved) ||
		!hasImportWarning(mixedRes.Warnings, coreapi.ImportWarningLinkTargetOutsideArchive) {
		t.Fatalf("expected unresolved and outside archive link warnings, got %+v", mixedRes.Warnings)
	}
	if mixedRes.LinkStats.Unresolved != 2 || mixedRes.LinkStats.Resolved != 0 {
		t.Fatalf("unexpected link stats: %+v", mixedRes.LinkStats)
	}
	// Verify README.md folded docs/ into a document node with child docs/child.md
	if len(mixedRes.Tree) != 1 || mixedRes.Tree[0].Kind != coreapi.SpaceNodeKindDocument || !mixedRes.Tree[0].DirectoryFolded {
		t.Fatalf("expected README.md to fold docs/ into document node: %+v", mixedRes.Tree)
	}
	_ = os.ErrNotExist
}

// P2-T113 验收暴露的同一类缺陷回归（Markdown 侧）：空标题、空列表项与空引用块
// 没有 inline 节点，解析器必须输出 `content: []`，否则 JSON 往返后
// `content: null` 会被 schema 拒绝并让提交失败。
func TestMarkdownEmptyBlocksEmitJSONArrays(t *testing.T) {
	t.Parallel()

	source := "# 有标题\n\n##\n\n- \n\n> \n\n正文。\n"
	parsed, err := markdown.Parse([]byte(source), markdown.ParseOptions{FileName: "edge.md", EntryPath: "edge.md"})
	if err != nil {
		t.Fatalf("markdown.Parse: %v", err)
	}
	assertValidKDoc(t, parsed.Body)

	rawJSON, _ := json.Marshal(parsed.Body)
	if strings.Contains(string(rawJSON), `"content":null`) {
		t.Fatalf("empty blocks must serialize content as [] not null: %s", rawJSON)
	}

	blocks, _ := parsed.Body["content"].([]any)
	seenEmpty := 0
	for _, item := range blocks {
		block, _ := item.(map[string]any)
		switch block["type"] {
		case "heading", "paragraph":
			content, ok := block["content"].([]any)
			if !ok {
				t.Fatalf("block content must be an array: %+v", block)
			}
			if len(content) == 0 {
				seenEmpty++
			}
		case "blockquote":
			items, _ := block["content"].([]any)
			if len(items) != 1 {
				t.Fatalf("expected one paragraph inside the empty quote: %+v", block)
			}
			inner, _ := items[0].(map[string]any)
			innerContent, ok := inner["content"].([]any)
			if !ok {
				t.Fatalf("blockquote paragraph content must be an array: %+v", inner)
			}
			if len(innerContent) != 0 {
				t.Fatalf("expected the quoted paragraph to stay empty: %+v", inner)
			}
		case "bulletList":
			items, _ := block["content"].([]any)
			if len(items) != 1 {
				t.Fatalf("expected one empty list item: %+v", block)
			}
			listItem, _ := items[0].(map[string]any)
			itemContent, ok := listItem["content"].([]any)
			if !ok {
				t.Fatalf("list item content must be an array: %+v", listItem)
			}
			if len(itemContent) != 1 {
				t.Fatalf("expected one paragraph inside the empty list item: %+v", listItem)
			}
			inner, _ := itemContent[0].(map[string]any)
			innerContent, ok := inner["content"].([]any)
			if !ok {
				t.Fatalf("list item paragraph content must be an array: %+v", inner)
			}
			if len(innerContent) != 0 {
				t.Fatalf("expected the list item paragraph to stay empty: %+v", inner)
			}
			seenEmpty++
		}
	}
	if seenEmpty < 2 {
		t.Fatalf("expected the empty heading and empty list item preserved, got %d (%s)", seenEmpty, rawJSON)
	}
}

func TestParseMarkdownSupportsMermaidBlockAndKeepsOtherFencesAsCodeBlock(t *testing.T) {
	t.Parallel()

	src := "# Diagram\n\n```mermaid\nflowchart LR\n  Draft --> Approved\n```\n\n```go\nfunc main() {}\n```\n"
	res, err := markdown.Parse([]byte(src), markdown.ParseOptions{FileName: "diagram.md"})
	if err != nil {
		t.Fatalf("Parse err: %v", err)
	}
	if _, err := transfer.ToCoreAPIKDoc(res.Body); err != nil {
		t.Fatalf("ToCoreAPIKDoc err: %v", err)
	}
	content, _ := res.Body["content"].([]any)
	if len(content) != 3 {
		t.Fatalf("expected 3 blocks, got %d: %+v", len(content), content)
	}
	mmd, _ := content[1].(map[string]any)
	if mmd["type"] != "mermaidBlock" {
		t.Fatalf("expected block[1] mermaidBlock, got %+v", mmd)
	}
	attrs, _ := mmd["attrs"].(map[string]any)
	if attrs["code"] != "flowchart LR\n  Draft --> Approved" {
		t.Fatalf("unexpected mermaid code: %+v", attrs)
	}
	codeBlk, _ := content[2].(map[string]any)
	if codeBlk["type"] != "codeBlock" {
		t.Fatalf("expected block[2] codeBlock, got %+v", codeBlk)
	}
}

func TestParseHTMLImgWhitelistQuotesAttributesAndSecurity(t *testing.T) {
	t.Parallel()

	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde}

	// 1. Whitelisted block & inline <img> with double, single, and unquoted attrs,
	// optional <br/>, table cell, heading, and inline flow; non-whitelist attrs discarded, zero html_stripped.
	src := `# Title <img src="img/badge.png" alt="Badge" width="16">

<img src="img/cover.webp" alt="Cover &amp; Guide" width="40%" style="border:0" class="hero" onclick="alert(1)"/>

<img src='img/single.png' alt='Single Quote' height="100" />
<br/>

<img src=img/unquoted.png alt=Unquoted width=50%>

<img src="./imgs/hero (1).png" width="60%"/><br/>

Before <img src="img/inline.png" alt="Inline Pic" onerror="evil()"> after.

| Col A | Col B |
| --- | --- |
| <img src="../tools/img/mf.jpg" width="20%" alt="Tool" /> | |
`
	resolvedMap := map[string]string{
		"img/badge.png":       "img/badge.png",
		"img/cover.webp":      "img/cover.webp",
		"img/single.png":      "img/single.png",
		"img/unquoted.png":    "img/unquoted.png",
		"./imgs/hero (1).png": "imgs/hero (1).png",
		"img/inline.png":      "img/inline.png",
		"../tools/img/mf.jpg": "tools/img/mf.jpg",
	}
	res, err := markdown.Parse([]byte(src), markdown.ParseOptions{
		FileName:  "book.md",
		EntryPath: "ch1/book.md",
		ResolveLocalImage: func(rawDest string) (string, []byte, string, bool) {
			canon, ok := resolvedMap[rawDest]
			if !ok {
				return "", nil, "", false
			}
			return canon, pngBytes, "image/png", true
		},
	})
	if err != nil {
		t.Fatalf("markdown.Parse err: %v", err)
	}
	assertValidKDoc(t, res.Body)

	if hasImportWarning(res.Warnings, coreapi.ImportWarningHTMLStripped) {
		t.Fatalf("unexpected html_stripped warning for whitelisted <img> tags: %+v", res.Warnings)
	}
	if hasImportWarning(res.Warnings, coreapi.ImportWarningImageUnavailable) {
		t.Fatalf("unexpected image_unavailable warning: %+v", res.Warnings)
	}
	if len(res.Images) != 7 {
		t.Fatalf("expected 7 resolved images, got %d: %+v", len(res.Images), res.Images)
	}
	altByRef := make(map[string]string, len(res.Images))
	for _, ref := range res.Images {
		if !ref.AltText.IsNull() && ref.AltText.IsSpecified() {
			altByRef[ref.SourceRef] = ref.AltText.MustGet()
		}
	}
	if altByRef["img/cover.webp"] != "Cover & Guide" {
		t.Fatalf("expected HTML-unescaped alt text, got %q", altByRef["img/cover.webp"])
	}
	if altByRef["img/single.png"] != "Single Quote" || altByRef["img/unquoted.png"] != "Unquoted" {
		t.Fatalf("unexpected single/unquoted alt texts: %+v", altByRef)
	}

	rawJSON, _ := json.Marshal(res.Body)
	if strings.Contains(string(rawJSON), "onclick") || strings.Contains(string(rawJSON), "onerror") || strings.Contains(string(rawJSON), "border:0") {
		t.Fatalf("non-whitelist HTML attributes leaked into KDoc: %s", rawJSON)
	}

	// Verify table cell carries the extracted image block.
	blocks, _ := res.Body["content"].([]any)
	lastBlk, _ := blocks[len(blocks)-1].(map[string]any)
	if lastBlk["type"] != "table" || len(collectImageAssetIDs(lastBlk)) != 1 {
		t.Fatalf("expected table with 1 image block in last block, got %+v", lastBlk)
	}

	// 2. Dangerous protocols, multi-tag mixed HTML, and missing src must still be stripped & emit html_stripped.
	dangerousCases := []struct {
		name string
		md   string
	}{
		{"javascript_block", `<img src="javascript:alert(1)" alt="xss">`},
		{"javascript_entity", `<img src="&#x6a;avascript:alert(1)" alt="xss">`},
		{"javascript_whitespace", `<img src="  Java&#x09;Script:alert(1)">`},
		{"data_block", `<img src="data:image/svg+xml,<svg onload=alert(1)>">`},
		{"vbscript_inline", `text <img src="vbscript:msgbox(1)"> end`},
		{"mixed_div_wrapper", `<div><img src="img/cover.webp"></div>`},
		{"two_imgs_in_html_block", "<img src=\"a.png\">\n<img src=\"b.png\">"},
		{"img_with_trailing_text_in_block", "<img src=\"a.png\">\nhello"},
		{"mixed_p_tag_with_text", `<p><img src="a.png"> hello</p>`},
		{"missing_src", `<img alt="no src">`},
		{"script_tag", `<script>alert(1)</script>`},
	}
	for _, tc := range dangerousCases {
		t.Run(tc.name, func(t *testing.T) {
			badRes, err := markdown.Parse([]byte(tc.md), markdown.ParseOptions{FileName: "bad.md"})
			if err != nil {
				t.Fatalf("Parse(%s) err: %v", tc.name, err)
			}
			assertValidKDoc(t, badRes.Body)
			if !hasImportWarning(badRes.Warnings, coreapi.ImportWarningHTMLStripped) {
				t.Fatalf("%s: expected html_stripped warning, got %+v", tc.name, badRes.Warnings)
			}
			if ids := collectImageAssetIDs(badRes.Body); len(ids) != 0 {
				t.Fatalf("%s: expected 0 image blocks, got %v", tc.name, ids)
			}
			if len(badRes.Images) != 0 {
				t.Fatalf("%s: expected 0 image refs, got %+v", tc.name, badRes.Images)
			}
		})
	}
}

func TestParseDocFabricAssetURIAndSpaceEncodedPaths(t *testing.T) {
	t.Parallel()

	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde}

	// 1. Valid and invalid docfabric://asset/{assetId} URIs across Markdown and <img>.
	assetSrc := `
![Arch](docfabric://asset/a_01JXYZ_valid-1)

<img src="docfabric://asset/a_01JXYZ_valid-2" alt="HTML Asset" width="50%" />

![BadSlash](docfabric://asset/a_bad/slash)

![Empty](docfabric://asset/)

<img src="docfabric://asset/bad?q=1" alt="BadQuery" />
`
	res, err := markdown.Parse([]byte(assetSrc), markdown.ParseOptions{FileName: "assets.md"})
	if err != nil {
		t.Fatalf("Parse(assetSrc) err: %v", err)
	}
	assertValidKDoc(t, res.Body)

	if hasImportWarning(res.Warnings, coreapi.ImportWarningHTMLStripped) {
		t.Fatalf("unexpected html_stripped for docfabric://asset/ <img>: %+v", res.Warnings)
	}
	if len(res.Images) != 2 {
		t.Fatalf("expected 2 valid docfabric://asset refs, got %d: %+v", len(res.Images), res.Images)
	}
	if res.Images[0].SourceRef != "docfabric://asset/a_01JXYZ_valid-1" || res.Images[1].SourceRef != "docfabric://asset/a_01JXYZ_valid-2" {
		t.Fatalf("unexpected docfabric://asset SourceRefs: %+v", res.Images)
	}
	bodyIDs := collectImageAssetIDs(res.Body)
	if len(bodyIDs) != 2 || bodyIDs[0] != res.Images[0].PlaceholderAssetId || bodyIDs[1] != res.Images[1].PlaceholderAssetId {
		t.Fatalf("body image blocks %v mismatch refs %+v", bodyIDs, res.Images)
	}
	// Only the 3 invalid docfabric://asset/ refs should emit image_unavailable.
	unavailCount := 0
	for _, w := range res.Warnings {
		if w.Code == coreapi.ImportWarningImageUnavailable {
			unavailCount++
		}
	}
	if unavailCount != 3 {
		t.Fatalf("expected 3 image_unavailable warnings for invalid asset IDs, got %d (%+v)", unavailCount, res.Warnings)
	}

	// 2. Space vs URL-encoded local paths normalize equivalently when ResolveLocalImage is nil.
	singleSpace, err := markdown.Parse([]byte(`<img src="./imgs/hero (1).png" width="60%"/><br/>`), markdown.ParseOptions{FileName: "a.md"})
	if err != nil {
		t.Fatalf("Parse(singleSpace): %v", err)
	}
	singleEncoded, err := markdown.Parse([]byte(`![Hero](./imgs/hero%20(1).png)`), markdown.ParseOptions{FileName: "b.md"})
	if err != nil {
		t.Fatalf("Parse(singleEncoded): %v", err)
	}
	if len(singleSpace.Images) != 1 || len(singleEncoded.Images) != 1 {
		t.Fatalf("expected 1 image each, got %d and %d", len(singleSpace.Images), len(singleEncoded.Images))
	}
	if singleSpace.Images[0].SourceRef != "./imgs/hero (1).png" || singleEncoded.Images[0].SourceRef != "./imgs/hero (1).png" {
		t.Fatalf("expected normalized SourceRef ./imgs/hero (1).png, got %q and %q", singleSpace.Images[0].SourceRef, singleEncoded.Images[0].SourceRef)
	}
	if singleSpace.Images[0].PlaceholderAssetId != singleEncoded.Images[0].PlaceholderAssetId {
		t.Fatalf("expected identical PlaceholderAssetId for space and %%20 paths, got %q vs %q", singleSpace.Images[0].PlaceholderAssetId, singleEncoded.Images[0].PlaceholderAssetId)
	}

	// External URL must NOT be unescaped.
	extRes, err := markdown.Parse([]byte(`![Remote](https://cdn.example.org/hero%20(1).png)`), markdown.ParseOptions{FileName: "ext.md"})
	if err != nil {
		t.Fatalf("Parse(ext): %v", err)
	}
	if len(extRes.Images) != 1 || extRes.Images[0].SourceRef != "https://cdn.example.org/hero%20(1).png" {
		t.Fatalf("external URL must stay raw, got %+v", extRes.Images)
	}

	// 3. ResolveLocalImage resolves both raw and url.PathUnescape paths.
	resolvedUnescaped, err := markdown.Parse([]byte(`![Hero](./imgs/hero%20(1).png)`), markdown.ParseOptions{
		FileName: "c.md",
		ResolveLocalImage: func(rawDest string) (string, []byte, string, bool) {
			if rawDest == "./imgs/hero (1).png" {
				return "imgs/hero (1).png", pngBytes, "image/png", true
			}
			return "", nil, "", false
		},
	})
	if err != nil {
		t.Fatalf("Parse(resolvedUnescaped): %v", err)
	}
	if hasImportWarning(resolvedUnescaped.Warnings, coreapi.ImportWarningImageUnavailable) || len(resolvedUnescaped.Images) != 1 || len(resolvedUnescaped.ImageBytes) != 1 {
		t.Fatalf("expected ./imgs/hero%%20(1).png resolved via unescaped fallback, got imgs=%+v warnings=%+v", resolvedUnescaped.Images, resolvedUnescaped.Warnings)
	}

	// 4. ZIP archive regression: <img> with space filename, table <img> with ../ path, and %20 Markdown link.
	zipBytes := buildTestZip(t, map[string]string{
		"book/chapter.md":        "# Chapter 1\n\n<img src=\"./imgs/hero (1).png\" width=\"60%\"/><br/>\n\n![Encoded](./imgs/hero%20(1).png)\n\n|<img src=\"../tools/img/mf.jpg\" width=\"20%\" />| |\n",
		"book/imgs/hero (1).png": string(pngBytes),
		"tools/img/mf.jpg":       string(pngBytes),
	})
	arch, err := markdown.ParseArchive(zipBytes, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive err: %v", err)
	}
	if arch.State != coreapi.ImportArchiveStateReady {
		t.Fatalf("expected ready archive, got %s (%+v)", arch.State, arch.BlockingErrors)
	}
	if hasImportWarning(arch.Warnings, coreapi.ImportWarningHTMLStripped) || hasImportWarning(arch.Warnings, coreapi.ImportWarningImageUnavailable) {
		t.Fatalf("unexpected warnings in ZIP import with <img> and space paths: %+v", arch.Warnings)
	}
	if arch.ImageCount != 2 || len(arch.ImageBytes) != 2 {
		t.Fatalf("expected 2 deduplicated ZIP images, got count=%d bytes=%d", arch.ImageCount, len(arch.ImageBytes))
	}
}

func TestParseArchiveReaderSkipImageBytesAndLazyRead(t *testing.T) {
	t.Parallel()
	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde}
	svgDrawing := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect width="120" height="80"/></svg>`)
	schemaDrawing := []byte(`{"schemaVersion":1,"viewport":{"width":120,"height":80},"elements":[{"id":"el_1","kind":"rectangle","text":"Node"}],"edges":[]}`)

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for name, content := range map[string][]byte{
		"index.md":                   []byte("# Guide\n\n![logo](assets/logo.png)\n\n![diagram](drawings/arch.svg)\n"),
		"assets/logo.png":            pngBytes,
		"drawings/arch.svg":          svgDrawing,
		"drawings/arch.drawing.json": schemaDrawing,
	} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	rawZip := zipBuf.Bytes()

	// Write to a temporary file to exercise *os.File io.ReaderAt + SkipImageBytes mode.
	tmpFile, err := os.CreateTemp(t.TempDir(), "stream-parse-*.zip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tmpFile.Write(rawZip); err != nil {
		t.Fatal(err)
	}

	parsed, err := markdown.ParseArchiveReader(tmpFile, int64(len(rawZip)), "", markdown.ArchiveParseOptions{
		SkipImageBytes: true,
	})
	if err != nil {
		t.Fatalf("ParseArchiveReader failed: %v", err)
	}
	if parsed.State != coreapi.ImportArchiveStateReady {
		t.Fatalf("unexpected state %s: %+v", parsed.State, parsed.BlockingErrors)
	}
	if len(parsed.ImageBytes) != 0 {
		t.Fatalf("expected zero buffered ImageBytes in SkipImageBytes mode, got %d", len(parsed.ImageBytes))
	}
	if parsed.ImageCount != 1 || len(parsed.Images) != 1 {
		t.Fatalf("expected 1 image ref, got count=%d refs=%d", parsed.ImageCount, len(parsed.Images))
	}
	if parsed.Images[0].ByteSize.IsNull() || parsed.Images[0].ByteSize.MustGet() != len(pngBytes) {
		t.Fatalf("expected accurate ByteSize=%d in metadata-only parse, got %+v", len(pngBytes), parsed.Images[0].ByteSize)
	}
	if len(parsed.Drawings) != 1 || !bytes.Equal(parsed.Drawings[0].SvgBytes, svgDrawing) {
		t.Fatalf("expected paired drawing resolved in SkipImageBytes mode, got %+v", parsed.Drawings)
	}

	lazyImg, err := parsed.ReadImageBytes(string(parsed.Images[0].PlaceholderAssetId), 8<<20)
	if err != nil {
		t.Fatalf("ReadImageBytes failed: %v", err)
	}
	if !bytes.Equal(lazyImg, pngBytes) {
		t.Fatalf("lazy image bytes mismatch")
	}
	if err := tmpFile.Close(); err != nil {
		t.Fatal(err)
	}

	// Explicit compressed size limit must still return IMPORT_PAYLOAD_TOO_LARGE.
	blocked, err := markdown.ParseArchiveReader(bytes.NewReader(rawZip), int64(len(rawZip)), "", markdown.ArchiveParseOptions{
		MaxCompressedBytes: 10,
		SkipImageBytes:     true,
	})
	if err != nil {
		t.Fatalf("ParseArchiveReader(MaxCompressedBytes): %v", err)
	}
	if blocked.State != coreapi.ImportArchiveStateBlocked || !hasBlockingCode(blocked.BlockingErrors, coreapi.ImportBlockingCodeImportPayloadTooLarge) {
		t.Fatalf("expected IMPORT_PAYLOAD_TOO_LARGE, got %+v", blocked.BlockingErrors)
	}
}

type orderedZipEntry struct {
	name    string
	content []byte
}

func buildOrderedTestZip(t *testing.T, entries []orderedZipEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, entry := range entries {
		w, err := zw.Create(entry.name)
		if err != nil {
			t.Fatalf("zip Create(%q): %v", entry.name, err)
		}
		if len(entry.content) > 0 {
			if _, err := w.Write(entry.content); err != nil {
				t.Fatalf("zip Write(%q): %v", entry.name, err)
			}
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip Close: %v", err)
	}
	return buf.Bytes()
}

func TestParseTitleExtractionRules(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name         string
		fileName     string
		md           string
		wantExplicit string
		wantSuggest  string
	}{
		{
			name:         "frontmatter_wins_over_h1_and_filename",
			fileName:     "fallback.md",
			md:           "---\ntitle: FM Title\n---\n\n# Body H1\n",
			wantExplicit: "FM Title",
			wantSuggest:  "FM Title",
		},
		{
			name:         "single_leading_top_level_h1",
			fileName:     "fallback.md",
			md:           "Intro paragraph before title.\n\n# Guide Title\n\n## Section\n",
			wantExplicit: "Guide Title",
			wantSuggest:  "Guide Title",
		},
		{
			name:         "h2_and_h3_do_not_hijack_filename",
			fileName:     "第 1 章 面向对象范式.md",
			md:           "## 概述\n\n### 子节\n",
			wantExplicit: "",
			wantSuggest:  "第 1 章 面向对象范式",
		},
		{
			name:         "multiple_top_level_h1_fall_back_to_filename",
			fileName:     "chapter-multi.md",
			md:           "# Section A\n\nText.\n\n# Section B\n\nMore text.\n",
			wantExplicit: "",
			wantSuggest:  "chapter-multi",
		},
		{
			name:         "h1_after_h2_falls_back_to_filename",
			fileName:     "after-h2.md",
			md:           "## 概述\n\n# Late Heading\n",
			wantExplicit: "",
			wantSuggest:  "after-h2",
		},
		{
			name:         "h1_inside_blockquote_does_not_count",
			fileName:     "quoted.md",
			md:           "> # Quoted Heading\n\nBody.\n",
			wantExplicit: "",
			wantSuggest:  "quoted",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := markdown.Parse([]byte(tc.md), markdown.ParseOptions{FileName: tc.fileName})
			if err != nil {
				t.Fatalf("Parse err: %v", err)
			}
			if res.ExplicitTitle != tc.wantExplicit {
				t.Fatalf("ExplicitTitle = %q, want %q", res.ExplicitTitle, tc.wantExplicit)
			}
			if res.SuggestedTitle != tc.wantSuggest {
				t.Fatalf("SuggestedTitle = %q, want %q", res.SuggestedTitle, tc.wantSuggest)
			}
		})
	}
}

func TestParseArchivePreservesZipOrderAndFolderTitles(t *testing.T) {
	t.Parallel()

	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde}

	t.Run("preserves_book_order_mixed_siblings_and_h2_filenames", func(t *testing.T) {
		zipBytes := buildOrderedTestZip(t, []orderedZipEntry{
			{name: "设计模式解析：面向对象设计的新视角.md", content: []byte("![cover](./assets/cover.png)\n\n## 目录\n")},
			{name: "内容简介.md", content: []byte("一段简介。\n")},
			{name: "前言/前言.md", content: []byte("## 已经拥有第一版，还要买第二版吗？\n\n正文。\n")},
			{name: "前言/关于本书所用体例的说明.md", content: []byte("## 如果你是 C# 开发者\n")},
			{name: "插页.md", content: []byte("## 表格说明\n")},
			{name: "第一部分 面向对象软件开发导论/第一部分 面向对象软件开发导论.md", content: []byte("## 概述\n")},
			{name: "第一部分 面向对象软件开发导论/第 1 章 面向对象范式/第 1 章 面向对象范式.md", content: []byte("## 概述\n")},
			{name: "第一部分 面向对象软件开发导论/第 1 章 面向对象范式/面向对象范式之前：功能分解.md", content: []byte("## 功能分解\n")},
			{name: "第一部分 面向对象软件开发导论/第 1 章 面向对象范式/小结.md", content: []byte("## 本章\n")},
			{name: "第一部分 面向对象软件开发导论/第 1 章 面向对象范式/复习题.md", content: []byte("## 观察题\n")},
			{name: "第三部分 设计模式/第三部分 设计模式.md", content: []byte("## 概述\n")},
			{name: "第三部分 设计模式/第 5 章 设计模式简介/第 5 章 设计模式简介.md", content: []byte("## 概述\n")},
			{name: "第三部分 设计模式/第 10 章 Bridge 模式/第 10 章 Bridge 模式.md", content: []byte("## 概述\n")},
			{name: "第二部分 传统面向对象设计的局限/第二部分 传统面向对象设计的局限.md", content: []byte("## 概述\n")},
			{name: "第二部分 传统面向对象设计的局限/第 3 章/理解术语.md", content: []byte("# 理解术语（显式标题）\n\n## 小节\n")},
			{name: "assets/cover.png", content: pngBytes},
		})

		arch, err := markdown.ParseArchive(zipBytes, markdown.ArchiveParseOptions{})
		if err != nil {
			t.Fatalf("ParseArchive err: %v", err)
		}
		if arch.State != coreapi.ImportArchiveStateReady {
			t.Fatalf("expected ready, got %s (%+v)", arch.State, arch.BlockingErrors)
		}

		wantTopTitles := []string{
			"设计模式解析：面向对象设计的新视角",
			"内容简介",
			"前言",
			"插页",
			"第一部分 面向对象软件开发导论",
			"第三部分 设计模式",
			"第二部分 传统面向对象设计的局限",
		}
		if len(arch.Tree) != len(wantTopTitles) {
			t.Fatalf("top tree len = %d, want %d", len(arch.Tree), len(wantTopTitles))
		}
		for i, want := range wantTopTitles {
			if arch.Tree[i].Title != want {
				t.Fatalf("Tree[%d].Title = %q, want %q", i, arch.Tree[i].Title, want)
			}
		}

		// Verify mixed sibling placement: 插页 is leaf doc between folded dirs 前言 and 第一部分.
		if arch.Tree[2].Kind != coreapi.SpaceNodeKindDocument || !arch.Tree[2].DirectoryFolded ||
			arch.Tree[3].Kind != coreapi.SpaceNodeKindDocument || arch.Tree[3].DirectoryFolded {
			t.Fatalf("unexpected mixed sibling kinds: Tree[2]=%+v Tree[3]=%+v", arch.Tree[2], arch.Tree[3])
		}

		// Verify 第一部分 -> 第 1 章 -> [面向对象范式之前：功能分解, 小结, 复习题]
		part1 := arch.Tree[4]
		if len(part1.Children) != 1 || part1.Children[0].Title != "第 1 章 面向对象范式" {
			t.Fatalf("unexpected part1 children: %+v", part1.Children)
		}
		ch1Children := part1.Children[0].Children
		wantCh1 := []string{"面向对象范式之前：功能分解", "小结", "复习题"}
		if len(ch1Children) != len(wantCh1) {
			t.Fatalf("ch1 children len = %d, want %d", len(ch1Children), len(wantCh1))
		}
		for i, want := range wantCh1 {
			if ch1Children[i].Title != want {
				t.Fatalf("ch1[%d].Title = %q, want %q", i, ch1Children[i].Title, want)
			}
		}

		// Verify 第 5 章 precedes 第 10 章.
		part3 := arch.Tree[5]
		if len(part3.Children) != 2 ||
			part3.Children[0].Title != "第 5 章 设计模式简介" ||
			part3.Children[1].Title != "第 10 章 Bridge 模式" {
			t.Fatalf("unexpected part3 chapter order: %+v", part3.Children)
		}

		// Verify single top-level H1 inside non-folded leaf doc still sets Title.
		part2 := arch.Tree[6]
		if len(part2.Children) != 1 || part2.Children[0].Kind != coreapi.SpaceNodeKindFolder ||
			len(part2.Children[0].Children) != 1 || part2.Children[0].Children[0].Title != "理解术语（显式标题）" {
			t.Fatalf("unexpected part2 structure: %+v", part2.Children)
		}

		// Verify OrderedDocs preserves the exact tree traversal order.
		var treeOrderPaths []string
		var walkTree func(nodes []*markdown.ParsedArchiveNode)
		walkTree = func(nodes []*markdown.ParsedArchiveNode) {
			for _, n := range nodes {
				if n.Kind == coreapi.SpaceNodeKindDocument {
					treeOrderPaths = append(treeOrderPaths, n.EntryPath)
				}
				walkTree(n.Children)
			}
		}
		walkTree(arch.Tree)
		if len(arch.OrderedDocs) != len(treeOrderPaths) {
			t.Fatalf("OrderedDocs len=%d != tree doc count=%d", len(arch.OrderedDocs), len(treeOrderPaths))
		}
		for i, doc := range arch.OrderedDocs {
			if doc.EntryPath != treeOrderPaths[i] {
				t.Fatalf("OrderedDocs[%d].EntryPath=%q != tree order %q", i, doc.EntryPath, treeOrderPaths[i])
			}
		}
	})

	t.Run("folded_index_and_readme_fall_back_to_dir_name_when_no_explicit_title", func(t *testing.T) {
		zipBytes := buildOrderedTestZip(t, []orderedZipEntry{
			{name: "docs/README.md", content: []byte("## 说明\n\n内容。\n")},
			{name: "docs/child.md", content: []byte("## 子页\n")},
			{name: "guide/index.md", content: []byte("## Overview\n\nBody.\n")},
			{name: "api/index.md", content: []byte("# API Reference\n\nBody.\n")},
		})

		arch, err := markdown.ParseArchive(zipBytes, markdown.ArchiveParseOptions{})
		if err != nil {
			t.Fatalf("ParseArchive err: %v", err)
		}
		if len(arch.Tree) != 3 {
			t.Fatalf("expected 3 top nodes, got %d", len(arch.Tree))
		}
		if arch.Tree[0].Title != "docs" || arch.Tree[0].Children[0].Title != "child" {
			t.Fatalf("unexpected docs node/child titles: %+v", arch.Tree[0])
		}
		if arch.Tree[1].Title != "guide" {
			t.Fatalf("expected guide/index.md fallback title 'guide', got %q", arch.Tree[1].Title)
		}
		if arch.Tree[2].Title != "API Reference" {
			t.Fatalf("expected explicit H1 title 'API Reference', got %q", arch.Tree[2].Title)
		}
	})

	t.Run("explicit_directory_headers_do_not_override_md_order", func(t *testing.T) {
		zipBytes := buildOrderedTestZip(t, []orderedZipEntry{
			{name: "b/", content: nil},
			{name: "a/", content: nil},
			{name: "empty-dir/", content: nil},
			{name: "a/1.md", content: []byte("## A1\n")},
			{name: "b/1.md", content: []byte("## B1\n")},
		})

		arch, err := markdown.ParseArchive(zipBytes, markdown.ArchiveParseOptions{})
		if err != nil {
			t.Fatalf("ParseArchive err: %v", err)
		}
		if len(arch.Tree) != 2 || arch.Tree[0].Path != "a" || arch.Tree[1].Path != "b" {
			t.Fatalf("expected directory order [a, b] following md entries, got %+v", arch.Tree)
		}
		if !hasImportWarning(arch.Warnings, coreapi.ImportWarningEmptyFolderSkipped) {
			t.Fatalf("expected empty_folder_skipped warning for empty-dir, got %+v", arch.Warnings)
		}
	})

	t.Run("export_space_zip_round_trip_preserves_non_alpha_order_and_h2_titles", func(t *testing.T) {
		h2Doc := func(id, title, heading string) *transfer.DocumentContent {
			return &transfer.DocumentContent{
				DocumentID: id,
				Locale:     "zh-CN",
				Title:      title,
				Body: map[string]any{
					"schema": "kdoc", "version": float64(1), "type": "document",
					"content": []any{
						map[string]any{
							"type":    "heading",
							"id":      "h-" + id,
							"attrs":   map[string]any{"level": float64(2)},
							"content": []any{map[string]any{"type": "text", "text": heading}},
						},
					},
				},
			}
		}

		bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
			SpaceID:     "sp-order",
			SpaceName:   "Order Book",
			Locale:      "zh-CN",
			ContentMode: transfer.ContentModeLatestDraft,
			Roots: []*transfer.TreeNodeInput{
				{
					ID: "fld-zeta", Kind: transfer.NodeKindFolder, Title: "Zeta", Position: 1,
					Children: []*transfer.TreeNodeInput{
						{ID: "doc-z", Kind: transfer.NodeKindDocument, Title: "Z-Last", Position: 1, Readable: true, HasLocale: true, Content: h2Doc("doc-z", "Z-Last", "Section")},
						{ID: "doc-a", Kind: transfer.NodeKindDocument, Title: "A-First", Position: 2, Readable: true, HasLocale: true, Content: h2Doc("doc-a", "A-First", "Section")},
					},
				},
				{ID: "doc-intro", Kind: transfer.NodeKindDocument, Title: "Intro", Position: 2, Readable: true, HasLocale: true, Content: h2Doc("doc-intro", "Intro", "Welcome")},
				{
					ID: "doc-beta", Kind: transfer.NodeKindDocument, Title: "Beta", Position: 3, Readable: true, HasLocale: true, Content: h2Doc("doc-beta", "Beta", "Beta Overview"),
					Children: []*transfer.TreeNodeInput{
						{ID: "doc-s10", Kind: transfer.NodeKindDocument, Title: "Sub-10", Position: 1, Readable: true, HasLocale: true, Content: h2Doc("doc-s10", "Sub-10", "Ten")},
						{ID: "doc-s2", Kind: transfer.NodeKindDocument, Title: "Sub-2", Position: 2, Readable: true, HasLocale: true, Content: h2Doc("doc-s2", "Sub-2", "Two")},
					},
				},
				{ID: "doc-alpha", Kind: transfer.NodeKindDocument, Title: "Alpha", Position: 4, Readable: true, HasLocale: true, Content: h2Doc("doc-alpha", "Alpha", "Alpha Intro")},
			},
		}, transfer.FuncResolver{})
		if err != nil {
			t.Fatalf("BuildSpaceBundle: %v", err)
		}
		exported, err := markdown.ExportSpaceZip(bundle, markdown.Options{})
		if err != nil {
			t.Fatalf("ExportSpaceZip: %v", err)
		}

		reimported, err := markdown.ParseArchive(exported.Data, markdown.ArchiveParseOptions{})
		if err != nil {
			t.Fatalf("ParseArchive(roundtrip): %v", err)
		}
		if reimported.State != coreapi.ImportArchiveStateReady {
			t.Fatalf("expected ready, got %s (%+v)", reimported.State, reimported.BlockingErrors)
		}

		wantTop := []string{"Zeta", "Intro", "Beta", "Alpha"}
		if len(reimported.Tree) != len(wantTop) {
			t.Fatalf("top len = %d, want %d", len(reimported.Tree), len(wantTop))
		}
		for i, want := range wantTop {
			if reimported.Tree[i].Title != want {
				t.Fatalf("Tree[%d].Title = %q, want %q", i, reimported.Tree[i].Title, want)
			}
		}
		zeta := reimported.Tree[0]
		if len(zeta.Children) != 2 || zeta.Children[0].Title != "Z-Last" || zeta.Children[1].Title != "A-First" {
			t.Fatalf("unexpected Zeta children order/titles: %+v", zeta.Children)
		}
		beta := reimported.Tree[2]
		if len(beta.Children) != 2 || beta.Children[0].Title != "Sub-10" || beta.Children[1].Title != "Sub-2" {
			t.Fatalf("unexpected Beta children order/titles: %+v", beta.Children)
		}
	})
}
