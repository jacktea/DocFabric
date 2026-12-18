package typst_test

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

var pdfPageTypeRe = regexp.MustCompile(`/Type\s*/Page\b`)

func TestTypstNestedMatrixNoTableHeadingPollutionAndRealCompile(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-mx-typst",
		Locale:     "zh-CN",
		Title:      "Nested Matrix PDF",
		Body:       nestedfixture.MatrixDocumentBody(),
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument: true,
		CoverDate:      "2026-12-06",
	})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}

	// 1. Table-cell heading must NOT emit #heading(...) or native Typst heading `=`.
	combined := pkg.CombinedTypst()
	for _, line := range strings.Split(combined, "\n") {
		if strings.Contains(line, nestedfixture.MatrixCellHeadingTitle) {
			if strings.Contains(line, "#heading(") || strings.HasPrefix(strings.TrimSpace(line), "=") {
				t.Fatalf("tableCell heading must not emit Typst heading/outline entry: %s", line)
			}
		}
	}
	if !strings.Contains(combined, nestedfixture.MatrixCellHeadingTitle) {
		t.Fatalf("tableCell heading text missing from generated Typst")
	}
	if !strings.Contains(combined, `#heading(level: 1)[`+nestedfixture.MatrixHeadingOutsideTableTitle+`]`) {
		t.Fatalf("top-level heading missing from generated Typst")
	}
	// 2. Nested images/drawings/mermaid inside containers/tableCell must use #df-nested-media.
	if !strings.Contains(combined, "#df-nested-media(") {
		t.Fatalf("expected #df-nested-media for nested container/tableCell media")
	}

	// 3. Real Typst compile when binary is available (with Space TOC enabled to verify outline()).
	if binPath, lookErr := exec.LookPath("typst"); lookErr == nil {
		spaceBundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
			SpaceID:     "sp-mx-typst",
			SpaceName:   "Nested Space",
			ProjectName: "DocFabric",
			Locale:      "zh-CN",
			ContentMode: transfer.ContentModeApproved,
			Roots: []*transfer.TreeNodeInput{
				{
					ID:                  "n-mx",
					Kind:                transfer.NodeKindDocument,
					DocumentID:          "doc-mx-typst",
					Title:               "Nested Matrix",
					Position:            1,
					Readable:            true,
					HasLocale:           true,
					HasApprovedRevision: true,
					Content: &transfer.DocumentContent{
						DocumentID: "doc-mx-typst",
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

		spacePkg, err := typst.Generate(spaceBundle, typst.Options{
			SingleDocument: false,
			CoverDate:      "2026-12-06",
		})
		if err != nil {
			t.Fatalf("typst.Generate(space): %v", err)
		}

		compiler := typst.NewCompiler(typst.CompilerConfig{
			BinPath:         binPath,
			FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
			PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
			Timeout:         60 * time.Second,
		})
		res, err := compiler.Compile(ctx, spacePkg)
		if err != nil {
			t.Fatalf("real typst compile failed for nested matrix: %v", err)
		}
		if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) || len(res.PDF) < 1000 {
			t.Fatalf("invalid compiled PDF output (%d bytes)", len(res.PDF))
		}

		// Verify Typst's own heading query (used by outline()) contains top-level headings
		// and excludes tableCell headings.
		tmpDir := t.TempDir()
		for _, f := range spacePkg.Files {
			dst := filepath.Join(tmpDir, filepath.FromSlash(f.RelPath))
			_ = os.MkdirAll(filepath.Dir(dst), 0o755)
			if err := os.WriteFile(dst, f.Data, 0o644); err != nil {
				t.Fatalf("write sandbox file %s: %v", f.RelPath, err)
			}
		}
		mainPath := filepath.Join(tmpDir, "main.typ")
		if err := os.WriteFile(mainPath, []byte(spacePkg.MainTypst), 0o644); err != nil {
			t.Fatalf("write main.typ: %v", err)
		}
		qCmd := exec.CommandContext(ctx, binPath, "query", "--root", tmpDir, mainPath, "heading")
		var qStderr bytes.Buffer
		qCmd.Stderr = &qStderr
		qOut, qErr := qCmd.Output()
		if qErr != nil {
			t.Fatalf("typst query heading failed: %v\nstderr=%s", qErr, qStderr.String())
		}
		var headings []map[string]any
		if err := json.Unmarshal(qOut, &headings); err != nil {
			t.Fatalf("unmarshal typst query output: %v\n%s", err, string(qOut))
		}
		queryJSON := string(qOut)
		if !strings.Contains(queryJSON, nestedfixture.MatrixHeadingOutsideTableTitle) {
			t.Fatalf("expected top-level heading in typst outline query, got: %s", queryJSON)
		}
		if strings.Contains(queryJSON, nestedfixture.MatrixCellHeadingTitle) {
			t.Fatalf("tableCell heading leaked into typst heading/outline query: %s", queryJSON)
		}

		if dumpDir := strings.TrimSpace(os.Getenv("DOCFABRIC_TYPST_DUMP_DIR")); dumpDir != "" {
			dst := filepath.Join(dumpDir, "matrix")
			_ = os.MkdirAll(dst, 0o755)
			for _, f := range spacePkg.Files {
				p := filepath.Join(dst, filepath.FromSlash(f.RelPath))
				_ = os.MkdirAll(filepath.Dir(p), 0o755)
				_ = os.WriteFile(p, f.Data, 0o644)
			}
			_ = os.WriteFile(filepath.Join(dst, "main.typ"), []byte(spacePkg.MainTypst), 0o644)
		}
	}
}

func TestTypstPaginatedLongTablesInsideContainersCompileMultiPage(t *testing.T) {
	t.Parallel()

	binPath, lookErr := exec.LookPath("typst")
	if lookErr != nil {
		t.Skip("typst binary not installed on host")
	}

	ctx := context.Background()
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "sp-mx-long",
		SpaceName:   "Long Table Pagination",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "n-long",
				Kind:                transfer.NodeKindDocument,
				DocumentID:          "doc-long",
				Title:               "Long Nested Tables",
				Position:            1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc-long",
					Locale:     "zh-CN",
					Title:      "Long Nested Tables",
					Body:       nestedfixture.LongPaginatedNestedBody(35),
				},
			},
		},
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument: false,
		CoverDate:      "2026-12-06",
	})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}

	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	res, err := compiler.Compile(ctx, pkg)
	if err != nil {
		t.Fatalf("real typst compile failed for paginated nested containers: %v", err)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
		t.Fatalf("invalid PDF output")
	}
	pages := len(pdfPageTypeRe.FindAllIndex(res.PDF, -1))
	if pages < 4 {
		t.Fatalf("expected multi-page paginated PDF (>= 4 pages across cover+toc+4 long nested tables), got %d pages", pages)
	}
	if dumpDir := strings.TrimSpace(os.Getenv("DOCFABRIC_TYPST_DUMP_DIR")); dumpDir != "" {
		dst := filepath.Join(dumpDir, "paginated")
		_ = os.MkdirAll(dst, 0o755)
		for _, f := range pkg.Files {
			p := filepath.Join(dst, filepath.FromSlash(f.RelPath))
			_ = os.MkdirAll(filepath.Dir(p), 0o755)
			_ = os.WriteFile(p, f.Data, 0o644)
		}
		_ = os.WriteFile(filepath.Join(dst, "main.typ"), []byte(pkg.MainTypst), 0o644)
	}
}
