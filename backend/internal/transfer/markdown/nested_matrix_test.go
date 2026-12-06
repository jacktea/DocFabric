package markdown_test

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

func TestMarkdownNestedMatrixExportAndSpaceZipRoundTrip(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "sp-mx-md",
		SpaceName:   "Nested MD Space",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "doc-mx",
				Kind:                transfer.NodeKindDocument,
				DocumentID:          "doc-mx",
				Title:               "Matrix Doc",
				Position:            1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc-mx",
					Locale:     "zh-CN",
					Title:      "Matrix Doc",
					Body:       nestedfixture.MatrixDocumentBody(),
				},
			},
		},
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	zipRes, err := markdown.ExportSpaceZip(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSpaceZip: %v", err)
	}
	files := unzipEntries(t, zipRes.Data)
	mdStr := string(files["Matrix Doc.md"])

	// Verify callout/details/steps prefixes & GFM pipe escaping in table cells.
	for _, want := range []string{
		"> **摘要**: Details With Table",
		"> | Feature | Status |",
		"> [!TIP]",
		`\|`,
		"Cell callout ending cell",
		"Inside cell details",
		"Direct table in step",
	} {
		if !strings.Contains(mdStr, want) {
			t.Fatalf("exported Markdown missing %q:\n%s", want, mdStr)
		}
	}

	// Verify no GFM table row has unescaped extra columns or broken lines.
	for _, line := range strings.Split(mdStr, "\n") {
		trimmed := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), ">"))
		trimmed = strings.TrimSpace(strings.TrimPrefix(trimmed, ">"))
		if strings.HasPrefix(trimmed, "| Feature |") || strings.HasPrefix(trimmed, "| Details Table |") {
			// Count unescaped pipes: should be exactly 3 (2 columns).
			unescaped := 0
			for i := 0; i < len(trimmed); i++ {
				if trimmed[i] == '|' && (i == 0 || trimmed[i-1] != '\\') {
					unescaped++
				}
			}
			if unescaped != 3 {
				t.Fatalf("expected 3 unescaped pipes in 2-col table row, got %d in %q", unescaped, trimmed)
			}
		}
	}

	// Round-trip via ParseArchive: must produce 100% kdoc.Validate-compliant KDoc.
	reimported, err := markdown.ParseArchive(zipRes.Data, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive: %v", err)
	}
	if reimported.State != coreapi.ImportArchiveStateReady || reimported.DocumentCount != 1 {
		t.Fatalf("expected ready archive with 1 doc, got state=%s docs=%d blocking=%+v",
			reimported.State, reimported.DocumentCount, reimported.BlockingErrors)
	}
	parsedDoc := reimported.OrderedDocs[0].Parsed
	assertValidKDoc(t, parsedDoc.Body)

	var rawBuf bytes.Buffer
	enc := json.NewEncoder(&rawBuf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(parsedDoc.Body)
	jsonStr := rawBuf.String()
	for _, want := range []string{
		nestedfixture.MatrixHeadingOutsideTableTitle,
		"Details With Table",
		"Tab Table & Image",
		"Cell item | pipe",
		"Cell callout ending cell",
		"Depth 3 table inside callout inside details:",
		"Direct table in step",
		`"type":"callout"`,
		`"type":"table"`,
		`"type":"drawingBlock"`,
	} {
		if !strings.Contains(jsonStr, want) {
			t.Fatalf("round-trip KDoc lost %q:\n%s", want, jsonStr)
		}
	}
}

func TestMarkdownParseNormalizesOverDeepContainersAndPreservesNestedCalloutTable(t *testing.T) {
	t.Parallel()

	// Hand-authored Markdown with:
	// 1. callout -> table (valid depth 2)
	// 2. 4-level blockquote -> blockquote -> callout -> callout (depth 4 -> normalized to <= 3)
	src := `# Deep Markdown

> [!NOTE]
>
> | Key | Val |
> | --- | --- |
> | k1 | v1 |

> Level 1
>
> > Level 2
> >
> > > [!TIP]
> > >
> > > > [!WARNING]
> > > > Over-deep surviving text
`
	res, err := markdown.Parse([]byte(src), markdown.ParseOptions{FileName: "deep.md"})
	if err != nil {
		t.Fatalf("markdown.Parse: %v", err)
	}
	assertValidKDoc(t, res.Body)

	if !hasImportWarning(res.Warnings, coreapi.ImportWarningStyleIgnored) {
		t.Fatalf("expected style_ignored warning when flattening depth-4 Markdown containers, got %+v", res.Warnings)
	}

	raw, _ := json.Marshal(res.Body)
	s := string(raw)
	for _, want := range []string{`"type":"callout"`, `"type":"table"`, "k1", "Over-deep surviving text"} {
		if !strings.Contains(s, want) {
			t.Fatalf("parsed normalized KDoc missing %q:\n%s", want, s)
		}
	}
}
