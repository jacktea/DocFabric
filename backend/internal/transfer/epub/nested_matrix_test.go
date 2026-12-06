package epub

import (
	"context"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

func TestEPUBNestedMatrixValidXHTMLCSSAndNoCellHeadingTOC(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "sp-mx-epub",
		SpaceName:   "Nested EPUB Space",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "n-mx",
				Kind:                transfer.NodeKindDocument,
				DocumentID:          "doc-mx-epub",
				Title:               "Nested Matrix",
				Position:            1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc-mx-epub",
					Locale:     "zh-CN",
					Title:      "Nested Matrix",
					Body:       nestedfixture.MatrixDocumentBody(),
				},
			},
		},
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	res, err := ExportSpaceWithResolver(ctx, bundle, Options{BookTitle: "Nested Matrix Book"}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("ExportSpaceWithResolver: %v", err)
	}

	_, contents := readZipEntries(t, res.Data)

	// 1. Validate all XML/XHTML entries in the EPUB archive.
	var chaptersXHTML string
	for name, data := range contents {
		if strings.HasSuffix(name, ".xhtml") || strings.HasSuffix(name, ".opf") || strings.HasSuffix(name, ".ncx") || strings.HasSuffix(name, ".xml") {
			assertValidXML(t, name, data)
		}
		if strings.HasPrefix(name, "OEBPS/chapters/") && strings.HasSuffix(name, ".xhtml") {
			chaptersXHTML += string(data)
		}
	}

	// 2. Verify CSS includes nested container/table-cell rules.
	css := string(contents["OEBPS/styles/book.css"])
	for _, selector := range []string{
		".df-details table",
		".df-tabs table",
		"td .df-callout",
		"td pre",
		"td img",
		"td .df-details",
		"p.df-cell-heading",
	} {
		if !strings.Contains(css, selector) {
			t.Fatalf("EPUB book.css missing nested selector %q", selector)
		}
	}

	// 3. Verify table-cell heading renders as p.df-cell-heading and does NOT enter nav.xhtml / toc.ncx.
	if !strings.Contains(chaptersXHTML, `class="df-cell-heading`) || !strings.Contains(chaptersXHTML, nestedfixture.MatrixCellHeadingTitle) {
		t.Fatalf("expected p.df-cell-heading for tableCell heading in chapter XHTML")
	}
	nav := string(contents["OEBPS/nav.xhtml"])
	ncx := string(contents["OEBPS/toc.ncx"])
	if !strings.Contains(nav, nestedfixture.MatrixHeadingOutsideTableTitle) {
		t.Fatalf("expected top-level heading in nav.xhtml")
	}
	if strings.Contains(nav, nestedfixture.MatrixCellHeadingTitle) || strings.Contains(ncx, nestedfixture.MatrixCellHeadingTitle) {
		t.Fatalf("tableCell heading leaked into EPUB TOC nav/ncx")
	}
}
