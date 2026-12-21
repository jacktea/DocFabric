package transfer_test

import (
	"archive/zip"
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/docx"
	"github.com/jacktea/DocFabric/pkg/transfer/epub"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/jacktea/DocFabric/pkg/transfer/typst"
)

func strPtr(s string) *string { return &s }

func makeTestPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			img.Set(x, y, color.RGBA{R: 29, G: 78, B: 216, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func assertValidZipEntries(t *testing.T, data []byte, wantEntries ...string) {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}
	seen := map[string]bool{}
	for _, f := range zr.File {
		seen[f.Name] = true
	}
	for _, want := range wantEntries {
		if !seen[want] {
			t.Fatalf("missing zip entry %q (have %v)", want, seen)
		}
	}
}

func resolveLocalTypstPackageCache() string {
	if env := strings.TrimSpace(os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE")); env != "" {
		return env
	}
	if cacheDir, err := os.UserCacheDir(); err == nil && cacheDir != "" {
		candidate := filepath.Join(cacheDir, "typst", "packages")
		if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func TestPureGoTransferClosedLoopPipeline(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	pngBytes := makeTestPNG(t)
	pngSHA := transfer.SHA256Hex(pngBytes)

	// 1. Parse Markdown with kdoc://doc, kdoc://asset, legacy docfabric://asset,
	// block IDs, table, math, and mermaid block.
	sourceMD := strings.Join([]string{
		"# Architecture Guide <!-- id=h_arch -->",
		"",
		"Refer to [Details](kdoc://doc/doc_detail#h_spec) and [Guide](kdoc://doc/doc_detail). <!-- id=p_ref -->",
		"",
		"<!-- id=img_kdoc -->",
		"![KDoc Diagram](kdoc://asset/ast_hero)",
		"",
		"<!-- id=img_legacy -->",
		"![Legacy Diagram](docfabric://asset/ast_legacy)",
		"",
		"<!-- id=div_1 -->",
		"---",
		"",
		"<!-- id=tbl_1 -->",
		"| Key | Value |",
		"| --- | --- |",
		"| Mode | Offline |",
		"",
		"<!-- id=math_1 -->",
		"$$",
		"E = mc^2",
		"$$",
		"",
		"<!-- id=mmd_1 -->",
		"```mermaid",
		"flowchart LR",
		"  MD --> KDoc",
		"```",
	}, "\n")

	parsedArch, err := markdown.Parse([]byte(sourceMD), markdown.ParseOptions{FileName: "arch.md"})
	if err != nil {
		t.Fatalf("markdown.Parse(arch): %v", err)
	}
	if verdict, issues := kdoc.NewFormal().Validate(parsedArch.Body); verdict != kdoc.VerdictValid {
		t.Fatalf("parsedArch invalid KDoc: %+v", issues)
	}

	// Annotated Markdown round-trip preserves block IDs, kdoc://doc, and kdoc://asset.
	annotated, err := markdown.RenderAnnotatedMarkdown(parsedArch.Body, markdown.Options{})
	if err != nil {
		t.Fatalf("RenderAnnotatedMarkdown: %v", err)
	}
	for _, want := range []string{
		"<!-- id=h_arch -->",
		"<!-- id=p_ref -->",
		"kdoc://doc/doc_detail#h_spec",
		"kdoc://doc/doc_detail",
		"kdoc://asset/ast_hero",
		"kdoc://asset/ast_legacy",
		"<!-- id=div_1 -->\n---",
	} {
		if !strings.Contains(annotated, want) {
			t.Fatalf("annotated markdown missing %q:\n%s", want, annotated)
		}
	}

	detailBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h_spec",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Spec Details"}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p_body",
				"content": []any{map[string]any{"type": "text", "text": "Zero infrastructure pure Go SDK."}},
			},
		},
	}

	// 2. Build multi-document Space ExportBundle with in-memory asset, mermaid & drawing resolvers.
	mermaidCode := "flowchart LR\n  MD --> KDoc"
	mermaidSHA := transfer.MermaidCodeSha256(mermaidCode)
	mermaidResolved := false
	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:   assetID,
				Filename:  assetID + ".png",
				MediaType: "image/png",
				ByteSize:  int64(len(pngBytes)),
				Data:      pngBytes,
			}, nil
		},
		Mermaid: func(_ context.Context, sha string) (*transfer.MermaidRender, error) {
			if sha == mermaidSHA {
				mermaidResolved = true
				return &transfer.MermaidRender{
					CodeSha256: sha,
					MediaType:  "image/png",
					ByteSize:   int64(len(pngBytes)),
					WidthPx:    16,
					HeightPx:   16,
					Data:       pngBytes,
				}, nil
			}
			return nil, nil
		},
	}

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "spc_e2e",
		SpaceName:   "SDK Space",
		ProjectName: "DocFabric SDK",
		Locale:      "en",
		ContentMode: transfer.ContentModeLatestDraft,
		Roots: []*transfer.TreeNodeInput{
			{
				ID: "doc_arch", Kind: transfer.NodeKindDocument, DocumentID: "doc_arch",
				Title: "Architecture Guide", Readable: true, HasLocale: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc_arch", Locale: "en", Title: "Architecture Guide", Body: parsedArch.Body,
				},
			},
			{
				ID: "doc_detail", Kind: transfer.NodeKindDocument, DocumentID: "doc_detail",
				Title: "Spec Details", Readable: true, HasLocale: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc_detail", Locale: "en", Title: "Spec Details", Body: detailBody,
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}
	if !mermaidResolved {
		t.Fatalf("expected MermaidResolver to be invoked")
	}
	diagrams := transfer.CollectUniqueMermaidDiagrams(bundle)
	if len(diagrams) != 1 || diagrams[0].CodeSha256 != mermaidSHA {
		t.Fatalf("unexpected unique mermaid diagrams: %+v", diagrams)
	}

	// 3. Export Markdown ZIP.
	mdZip, err := markdown.ExportSpaceZip(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("markdown.ExportSpaceZip: %v", err)
	}
	assertValidZipEntries(t, mdZip.Data, "Architecture Guide.md", "Spec Details.md", "assets/ast_hero.png", "assets/ast_legacy.png")

	// 4. Export DOCX (single + space) and re-parse DOCX -> KDoc.
	docxSingle, err := docx.ExportDocument(ctx, &transfer.DocumentContent{
		DocumentID: "doc_arch", Locale: "en", Title: "Architecture Guide", Body: parsedArch.Body,
	}, resolver, docx.Options{})
	if err != nil {
		t.Fatalf("docx.ExportDocument: %v", err)
	}
	assertValidZipEntries(t, docxSingle.Data, "[Content_Types].xml", "word/document.xml")

	docxSpace, err := docx.ExportSpaceSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("docx.ExportSpaceSingleDocument: %v", err)
	}
	assertValidZipEntries(t, docxSpace.Data, "[Content_Types].xml", "word/document.xml")

	docxParsed, err := docx.Parse(docxSingle.Data, docx.ParseOptions{FileName: "arch.docx"})
	if err != nil {
		t.Fatalf("docx.Parse round-trip: %v", err)
	}
	if verdict, issues := kdoc.NewFormal().Validate(docxParsed.Body); verdict != kdoc.VerdictValid {
		t.Fatalf("docxParsed invalid KDoc: %+v", issues)
	}

	// 5. Export EPUB (single + space).
	epubSingle, err := epub.ExportSingleDocument(ctx, &transfer.DocumentContent{
		DocumentID: "doc_arch", Locale: "en", Title: "Architecture Guide", Body: parsedArch.Body,
	}, resolver, epub.Options{})
	if err != nil {
		t.Fatalf("epub.ExportSingleDocument: %v", err)
	}
	assertValidZipEntries(t, epubSingle.Data, "mimetype", "META-INF/container.xml")

	epubSpace, err := epub.ExportSpaceWithResolver(ctx, bundle, epub.Options{BookTitle: "SDK Book"}, resolver)
	if err != nil {
		t.Fatalf("epub.ExportSpaceWithResolver: %v", err)
	}
	assertValidZipEntries(t, epubSpace.Data, "mimetype", "META-INF/container.xml")

	// 6. Export and re-open .dfpkg native package in temp dir.
	pkgPath := filepath.Join(t.TempDir(), "sdk-space.dfpkg")
	pkgFile, err := os.Create(pkgPath)
	if err != nil {
		t.Fatalf("create dfpkg: %v", err)
	}
	exportedAt := time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC)
	if _, err := nativepkg.WritePackage(pkgFile, nativepkg.PackageInput{
		Config: nativepkg.WriterConfig{
			Kind:        nativepkg.KindSpace,
			Scope:       nativepkg.ScopeFull,
			ContentMode: nativepkg.ContentModeWorkingCopy,
			ExportedAt:  exportedAt,
			Locales:     []string{"en"},
		},
		Space: &nativepkg.SpaceSnapshot{
			Space: nativepkg.SpaceMetadata{
				OriginalID:      "spc_e2e",
				Name:            "SDK Space",
				Slug:            "sdk-space",
				Description:     "Pure Go closed-loop test",
				DefaultAudience: "Internal",
				DefaultLocale:   nil,
			},
			Nodes: []nativepkg.SpaceNode{
				{OriginalID: "doc_arch", Kind: nativepkg.NodeKindDocument, ParentOriginalID: nil, Position: 1, DocumentID: strPtr("doc_arch")},
				{OriginalID: "doc_detail", Kind: nativepkg.NodeKindDocument, ParentOriginalID: nil, Position: 2, DocumentID: strPtr("doc_detail")},
			},
		},
		Documents: []nativepkg.DocumentBundle{
			{
				Document: nativepkg.DocumentMetadata{OriginalID: "doc_arch"},
				Variants: []nativepkg.Variant{
					{Locale: "en", Title: "Architecture Guide", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: parsedArch.Body},
				},
			},
			{
				Document: nativepkg.DocumentMetadata{OriginalID: "doc_detail"},
				Variants: []nativepkg.Variant{
					{Locale: "en", Title: "Spec Details", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: detailBody},
				},
			},
		},
		Assets: []nativepkg.AssetEntry{
			{OriginalID: "ast_hero", Name: "hero.png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), SHA256: pngSHA, BlobPath: "blobs/" + pngSHA},
			{OriginalID: "ast_legacy", Name: "legacy.png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), SHA256: pngSHA, BlobPath: "blobs/" + pngSHA},
		},
		Blobs: map[string][]byte{
			pngSHA: pngBytes,
		},
	}); err != nil {
		_ = pkgFile.Close()
		t.Fatalf("nativepkg.WritePackage: %v", err)
	}
	if err := pkgFile.Close(); err != nil {
		t.Fatalf("close dfpkg: %v", err)
	}

	opened, closer, err := nativepkg.OpenArchiveFile(pkgPath, nil)
	if err != nil {
		t.Fatalf("nativepkg.OpenArchiveFile: %v", err)
	}
	defer func() { _ = closer.Close() }()
	if len(opened.Documents) != 2 || len(opened.Assets) != 2 {
		t.Fatalf("unexpected dfpkg counts: docs=%d assets=%d", len(opened.Documents), len(opened.Assets))
	}
	gotBlob, err := opened.ReadBlobBytes(pngSHA)
	if err != nil || !bytes.Equal(gotBlob, pngBytes) {
		t.Fatalf("dfpkg blob round-trip mismatch: err=%v len=%d", err, len(gotBlob))
	}

	// 7. Generate Typst source and compile PDF when local typst + offline mitex cache exist.
	pkg, err := typst.Generate(bundle, typst.Options{CoverDate: "2026-12-21"})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	if !pkg.UsesMitex {
		t.Fatalf("expected mathBlock to require mitex")
	}
	if binPath, err := exec.LookPath("typst"); err == nil {
		if pkgCache := resolveLocalTypstPackageCache(); pkgCache != "" {
			extraFontDir := t.TempDir()
			compiler := typst.NewCompiler(typst.CompilerConfig{
				BinPath:         binPath,
				FontPaths:       []string{extraFontDir},
				PackageCacheDir: pkgCache,
				Timeout:         60 * time.Second,
			})
			pdfRes, err := compiler.CompileWithFallback(ctx, pkg, typst.Options{})
			if err != nil {
				t.Fatalf("typst.CompileWithFallback failed: %v", err)
			}
			if !bytes.HasPrefix(pdfRes.PDF, []byte("%PDF-")) {
				t.Fatalf("compiled PDF missing header, got %d bytes", len(pdfRes.PDF))
			}
		} else {
			t.Log("offline typst package cache unavailable; skipped real PDF compile")
		}
	} else {
		t.Log("typst binary unavailable; skipped real PDF compile")
	}
}
