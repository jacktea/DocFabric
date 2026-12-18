package typst_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

var (
	// Passes transfer.IsWellFormedSVG (valid XML <svg>) but fails typst 0.15.1 usvg parser
	// at layout/measure time without emitting a docs/*.typ frame in stderr.
	zeroDimInvalidSVG = []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"></svg>`)

	// Valid SVG for healthy media blocks.
	validTestSVG = []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" fill="#2563EB"/></svg>`)
)

func requireRealTypstCompiler(t *testing.T, timeout time.Duration) *typst.Compiler {
	t.Helper()
	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed; skipping real typst compile test")
	}
	return typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: resolveTypstPackageCacheForTest(),
		Timeout:         timeout,
	})
}

func assertNoInternalTermsInWarnings(t *testing.T, warnings []coreapi.ExportWarning) {
	t.Helper()
	for _, w := range warnings {
		lower := strings.ToLower(w.Message)
		for _, forbidden := range []string{"typst", "ast", "schema", "s3", "/tmp", "sandbox", "mitex", "while calling", "error:"} {
			if strings.Contains(lower, forbidden) {
				t.Fatalf("author-facing ExportWarning %q leaked internal term %q: %q", w.Code, forbidden, w.Message)
			}
		}
		if strings.HasPrefix(strings.ToLower(string(w.Code)), "typst_") {
			t.Fatalf("ExportWarningCode must stay engine-neutral, got %q", w.Code)
		}
	}
}

func hasWarningForDoc(warnings []coreapi.ExportWarning, code coreapi.ExportWarningCode, docID string) bool {
	for _, w := range warnings {
		if w.Code != code {
			continue
		}
		if docID == "" {
			return true
		}
		for _, id := range w.DocumentIds {
			if string(id) == docID {
				return true
			}
		}
	}
	return false
}

func docIDsInWarning(warnings []coreapi.ExportWarning, code coreapi.ExportWarningCode) map[string]bool {
	out := make(map[string]bool)
	for _, w := range warnings {
		if w.Code != code {
			continue
		}
		for _, id := range w.DocumentIds {
			out[string(id)] = true
		}
	}
	return out
}

func simpleDocNode(docID, title string, content []any) *transfer.TreeNodeInput {
	return &transfer.TreeNodeInput{
		ID:                  docID,
		DocumentID:          docID,
		Kind:                transfer.NodeKindDocument,
		Title:               title,
		Slug:                docID,
		Position:            1,
		Readable:            true,
		HasLocale:           true,
		HasApprovedRevision: true,
		Content: &transfer.DocumentContent{
			DocumentID: docID,
			Locale:     "zh-CN",
			Title:      title,
			Slug:       docID,
			Body: map[string]any{
				"schema":  "kdoc",
				"version": float64(1),
				"type":    "document",
				"content": content,
			},
		},
	}
}

func paraBlock(id, txt string) map[string]any {
	return map[string]any{
		"type": "paragraph",
		"id":   id,
		"content": []any{
			map[string]any{"type": "text", "text": txt},
		},
	}
}

func runtimeBrokenMitexBlock(id string) map[string]any {
	// Passes isSupportedMitexLatex (balanced braces, whitelisted \frac), fails mitex 0.2.7 at compile time.
	return map[string]any{
		"type":  "mathBlock",
		"id":    id,
		"attrs": map[string]any{"latex": `\frac{1}`, "align": "center"},
	}
}

func TestTypstPerDocSplitRootPathsAndCentralizedAttachments(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	pngBytes := makeInlinePNG(24, 24)
	attBytes := []byte("%PDF-1.4\n%centralized-attachment-bytes\n")

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "ast-img":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "fig.png", MediaType: "image/png",
					ByteSize: int64(len(pngBytes)), Data: pngBytes,
				}, nil
			case "ast-att":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "appendix.pdf", MediaType: "application/pdf",
					ByteSize: int64(len(attBytes)), Data: attBytes,
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
	}

	doc1 := simpleDocNode("doc-alpha", "Alpha", []any{
		paraBlock("p1", "Plain intro without math"),
		map[string]any{"type": "image", "id": "img1", "attrs": map[string]any{"assetId": "ast-img", "altText": "Fig"}},
		map[string]any{"type": "attachment", "id": "att1", "attrs": map[string]any{"assetId": "ast-att"}},
	})
	doc2 := simpleDocNode("doc-beta", "Beta", []any{
		map[string]any{"type": "mathBlock", "id": "m1", "attrs": map[string]any{"latex": `E = mc^2`}},
		map[string]any{"type": "attachment", "id": "att2", "attrs": map[string]any{"assetId": "ast-att"}},
	})
	doc2.Position = 2

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "sp-split",
		SpaceName:   "Split Test",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots:       []*transfer.TreeNodeInput{doc1, doc2},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument:  false,
		CoverDate:       "2026-12-18",
		CoverImageAsset: &transfer.ExportAsset{AssetID: "cov", Filename: "cov.png", MediaType: "image/png", Data: pngBytes},
	})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	if err := verifySourcePackageInvariants(pkg); err != nil {
		t.Fatalf("verifySourcePackageInvariants: %v", err)
	}
	if len(pkg.DocFiles) != 2 {
		t.Fatalf("expected 2 DocFiles, got %d", len(pkg.DocFiles))
	}
	if !strings.Contains(pkg.MainTypst, `#import "/template.typ": *`) {
		t.Fatalf("MainTypst missing root template import")
	}
	if strings.Contains(pkg.MainTypst, `#import "@preview/mitex`) {
		t.Fatalf("MainTypst should not import mitex directly")
	}
	if strings.Count(pkg.MainTypst, `#pdf.attach("/attachments/`) != 1 {
		t.Fatalf("expected exactly 1 centralized #pdf.attach in MainTypst:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `<doc-doc-alpha>`) || !strings.Contains(pkg.MainTypst, `<doc-doc-beta>`) {
		t.Fatalf("MainTypst missing doc skeleton anchors:\n%s", pkg.MainTypst)
	}

	df1, ok1 := pkg.DocFileByID("doc-alpha")
	df2, ok2 := pkg.DocFileByID("doc-beta")
	if !ok1 || !ok2 {
		t.Fatalf("DocFileByID lookup failed")
	}
	if df1.UsesMitex || strings.Contains(df1.Source, "@preview/mitex") {
		t.Fatalf("doc-alpha without math must not import mitex:\n%s", df1.Source)
	}
	if !df2.UsesMitex || !strings.Contains(df2.Source, `#import "@preview/mitex:0.2.7": mitex, mi`) {
		t.Fatalf("doc-beta with math must import mitex:\n%s", df2.Source)
	}
	if !strings.Contains(df1.Source, `image("/assets/`) {
		t.Fatalf("doc-alpha expected root-absolute /assets/ path:\n%s", df1.Source)
	}
	if len(df1.BlockRanges) != 3 || df1.BlockRanges[0].StartLine <= 0 || df1.BlockRanges[2].EndLine < df1.BlockRanges[0].StartLine {
		t.Fatalf("unexpected doc-alpha BlockRanges: %+v", df1.BlockRanges)
	}
	if !strings.Contains(pkg.CombinedTypst(), "Plain intro without math") || !strings.Contains(pkg.CombinedTypst(), `mitex("E = mc^2")`) {
		t.Fatalf("CombinedTypst missing merged doc contents")
	}
}

func TestTypstFallbackStep0BadCoverStrippedAndSystemErrorFailsFast(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	compiler := requireRealTypstCompiler(t, 60*time.Second)

	// 1. Zero-dimension SVG cover image passes pre-check XML validation but crashes Typst at compile time.
	// Step 0 empty-shell check must strip the cover image, emit image_unavailable, and still deliver PDF.
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "sp-step0",
		SpaceName:   "Step0 Cover Space",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			simpleDocNode("doc-ok-1", "Healthy Chapter", []any{paraBlock("p1", "Healthy body survives cover failure.")}),
		},
	}, nil)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	res, err := typst.ExportPDF(ctx, bundle, typst.Options{
		SingleDocument: false,
		CoverDate:      "2026-12-18",
		CoverImageAsset: &transfer.ExportAsset{
			AssetID:   "ast-zero-svg-cover",
			Filename:  "zero-cover.svg",
			MediaType: "image/svg+xml",
			Data:      zeroDimInvalidSVG,
		},
	}, nil, compiler)
	if err != nil {
		t.Fatalf("ExportPDF with bad SVG cover should recover via Step 0, got: %v", err)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid %%PDF- output")
	}
	if !hasWarningForDoc(res.Warnings, coreapi.ExportWarningImageUnavailable, "") {
		t.Fatalf("expected image_unavailable warning when cover stripped, got %+v", res.Warnings)
	}
	if hasWarningForDoc(res.Warnings, coreapi.ExportWarningRenderBlockDegraded, "") || hasWarningForDoc(res.Warnings, coreapi.ExportWarningRenderDocumentDegraded, "") {
		t.Fatalf("healthy body doc should not be degraded when only cover failed: %+v", res.Warnings)
	}
	assertNoInternalTermsInWarnings(t, res.Warnings)

	// 2. Broken template.typ causes Step 0 empty shell to fail systematically with ErrRenderFailed (no fallback).
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: false, CoverDate: "2026-12-18"})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	for i := range pkg.Files {
		if pkg.Files[i].RelPath == "template.typ" {
			pkg.Files[i].Data = []byte("#let broken = [unclosed")
		}
	}
	_, sysErr := compiler.CompileWithFallback(ctx, pkg, typst.Options{SingleDocument: false})
	if !errors.Is(sysErr, typst.ErrRenderFailed) {
		t.Fatalf("expected ErrRenderFailed for broken template.typ in Step 0, got %v", sysErr)
	}
}

func TestTypstFallbackFastPathGuardsStrictTimeoutUnavailable(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-strict",
		Locale:     "zh-CN",
		Title:      "Strict Guard",
		Body: map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": []any{runtimeBrokenMitexBlock("bad-m")},
		},
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	// 1. Missing binary -> ErrRendererUnavailable
	_, unavailErr := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true}, nil, typst.NewCompiler(typst.CompilerConfig{}))
	if !errors.Is(unavailErr, typst.ErrRendererUnavailable) {
		t.Fatalf("expected ErrRendererUnavailable, got %v", unavailErr)
	}

	// 2. Slow fake typst -> ErrCompileTimeout (must NOT enter fallback)
	tmpBinDir := t.TempDir()
	slowBin := filepath.Join(tmpBinDir, "slow-typst")
	if err := os.WriteFile(slowBin, []byte("#!/bin/sh\nsleep 2\n"), 0o755); err != nil {
		t.Fatalf("write slow-typst: %v", err)
	}
	_, timeoutErr := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true}, nil, typst.NewCompiler(typst.CompilerConfig{
		BinPath: slowBin,
		Timeout: 80 * time.Millisecond,
	}))
	if !errors.Is(timeoutErr, typst.ErrCompileTimeout) {
		t.Fatalf("expected ErrCompileTimeout without fallback, got %v", timeoutErr)
	}

	// 3. StrictMode == true with real typst -> immediate ErrRenderFailed (no fallback degradation)
	compiler := requireRealTypstCompiler(t, 60*time.Second)
	_, strictErr := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true, StrictMode: true}, nil, compiler)
	if !errors.Is(strictErr, typst.ErrRenderFailed) {
		t.Fatalf("expected ErrRenderFailed under StrictMode=true, got %v", strictErr)
	}
}

func TestTypstFallbackProbeStubsPreventCrossDocFalsePositives(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	compiler := requireRealTypstCompiler(t, 60*time.Second)

	// Doc A links to a specific block inside Doc B. Doc B fails because of a zero-dim SVG
	// (no docs/*.typ frame in stderr -> forces binary search). Without probe_stubs.typ, probing
	// Doc A alone would fail with "label <blk-doc-b-target-p> does not exist" and falsely degrade Doc A.
	docA := &transfer.TreeNodeInput{
		ID: "doc-a", DocumentID: "doc-a", Kind: transfer.NodeKindDocument, Title: "Doc A Caller",
		Position: 1, Readable: true, HasLocale: true, HasApprovedRevision: true,
		Content: &transfer.DocumentContent{
			DocumentID: "doc-a", Locale: "zh-CN", Title: "Doc A Caller",
			Body: map[string]any{
				"schema": "kdoc", "version": float64(1), "type": "document",
				"content": []any{
					map[string]any{
						"type": "paragraph", "id": "p-link-b",
						"content": []any{
							map[string]any{
								"type": "text", "text": "Jump to target block in Doc B",
								"marks": []any{map[string]any{
									"type": "documentLink",
									"attrs": map[string]any{
										"occurrenceId": "occ-ab-1",
										"documentId":   "doc-b",
										"blockId":      "target-p",
									},
								}},
							},
						},
					},
				},
			},
		},
	}
	docB := simpleDocNode("doc-b", "Doc B Bad SVG", []any{
		paraBlock("target-p", "Target paragraph referenced by Doc A"),
		map[string]any{"type": "image", "id": "bad-svg-img", "attrs": map[string]any{"assetId": "ast-zero-svg", "altText": "Bad SVG"}},
	})
	docB.Position = 2

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			if assetID == "ast-zero-svg" {
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "zero.svg", MediaType: "image/svg+xml",
					ByteSize: int64(len(zeroDimInvalidSVG)), Data: zeroDimInvalidSVG,
				}, nil
			}
			return nil, os.ErrNotExist
		},
	}

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID: "sp-stubs", SpaceName: "Probe Stubs Isolation", ProjectName: "DocFabric",
		Locale: "zh-CN", ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{docA, docB},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: false, CoverDate: "2026-12-18"}, resolver, compiler)
	if err != nil {
		t.Fatalf("ExportPDF failed: %v", err)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid %%PDF- output")
	}
	if hasWarningForDoc(res.Warnings, coreapi.ExportWarningRenderBlockDegraded, "doc-a") ||
		hasWarningForDoc(res.Warnings, coreapi.ExportWarningRenderDocumentDegraded, "doc-a") {
		t.Fatalf("Doc A was falsely degraded despite probe_stubs.typ: %+v", res.Warnings)
	}
	if !hasWarningForDoc(res.Warnings, coreapi.ExportWarningRenderBlockDegraded, "doc-b") {
		t.Fatalf("expected Doc B to recover via render_block_degraded, got %+v", res.Warnings)
	}
	assertNoInternalTermsInWarnings(t, res.Warnings)
}

func TestTypstFallbackBlockAndDocumentDegradationSingleAndMultiDoc(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	compiler := requireRealTypstCompiler(t, 90*time.Second)

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "ast-zero-svg":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "zero.svg", MediaType: "image/svg+xml",
					ByteSize: int64(len(zeroDimInvalidSVG)), Data: zeroDimInvalidSVG,
				}, nil
			case "ast-ok-svg":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "ok.svg", MediaType: "image/svg+xml",
					ByteSize: int64(len(validTestSVG)), Data: validTestSVG,
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
		DocumentRef: func(_ context.Context, docID, blockID string) (*transfer.DocumentRefContent, error) {
			if docID == "secret-doc" {
				return nil, os.ErrPermission
			}
			return nil, os.ErrNotExist
		},
	}

	// 1. SingleDocument O(1) mitex block degradation + preserved nested block anchor.
	singleBundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-single-blk",
		Locale:     "zh-CN",
		Title:      "Single Block Degrade",
		Body: map[string]any{
			"schema": "kdoc", "version": float64(1), "type": "document",
			"content": []any{
				map[string]any{
					"type": "paragraph", "id": "p-link",
					"content": []any{
						map[string]any{"type": "text", "text": "Jump nested", "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "#nested-p"}}}},
					},
				},
				map[string]any{
					"type": "callout", "id": "co-bad", "attrs": map[string]any{"kind": "info"},
					"content": []any{
						paraBlock("nested-p", "Surviving nested text inside degraded callout"),
						map[string]any{
							"type": "paragraph", "id": "nested-math-p",
							"content": []any{
								map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": `\begin{array}{z} 1 & 2 \end{array}`}},
							},
						},
					},
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	singleRes, err := typst.ExportPDF(ctx, singleBundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-18"}, resolver, compiler)
	if err != nil {
		t.Fatalf("ExportPDF single-doc block degradation failed: %v", err)
	}
	if !bytes.HasPrefix(singleRes.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid single-doc PDF")
	}
	if !hasWarningForDoc(singleRes.Warnings, coreapi.ExportWarningRenderBlockDegraded, "doc-single-blk") {
		t.Fatalf("expected render_block_degraded on single doc, got %+v", singleRes.Warnings)
	}
	if len(singleRes.Diagnostics) == 0 || singleRes.Diagnostics[0].BlockIdx != 1 || singleRes.Diagnostics[0].BlockID != "co-bad" {
		t.Fatalf("expected detailed O(1) diagnostic for block 1 (co-bad), got %+v", singleRes.Diagnostics)
	}

	// 2. Document-level escalation: 5 runtime-bad mitex + 1 bad zero-dim SVG + healthy paragraph + unauthorized documentRef.
	// Exceeds Step 2a 4-iteration limit and fails each single-category Step 2b strip -> escalates to Step 2c plain text.
	docEscalated := simpleDocNode("doc-escalated", "Escalated Doc", []any{
		runtimeBrokenMitexBlock("m1"),
		runtimeBrokenMitexBlock("m2"),
		runtimeBrokenMitexBlock("m3"),
		runtimeBrokenMitexBlock("m4"),
		runtimeBrokenMitexBlock("m5"),
		map[string]any{"type": "image", "id": "img-bad", "attrs": map[string]any{"assetId": "ast-zero-svg", "altText": "BadSVG"}},
		paraBlock("kept-target", "Healthy plain text paragraph preserved during document fallback"),
		map[string]any{"type": "documentRef", "id": "unauth-ref", "attrs": map[string]any{"documentId": "secret-doc", "blockId": "sec-b1"}},
	})
	docLinker := &transfer.TreeNodeInput{
		ID: "doc-linker", DocumentID: "doc-linker", Kind: transfer.NodeKindDocument, Title: "Linker Doc",
		Position: 2, Readable: true, HasLocale: true, HasApprovedRevision: true,
		Content: &transfer.DocumentContent{
			DocumentID: "doc-linker", Locale: "zh-CN", Title: "Linker Doc",
			Body: map[string]any{
				"schema": "kdoc", "version": float64(1), "type": "document",
				"content": []any{
					map[string]any{
						"type": "paragraph", "id": "p-x",
						"content": []any{
							map[string]any{
								"type": "text", "text": "Link to kept block",
								"marks": []any{map[string]any{
									"type":  "documentLink",
									"attrs": map[string]any{"occurrenceId": "occ-esc-1", "documentId": "doc-escalated", "blockId": "kept-target"},
								}},
							},
						},
					},
				},
			},
		},
	}

	multiBundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID: "sp-esc", SpaceName: "Escalation Test", ProjectName: "DocFabric",
		Locale: "zh-CN", ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{docEscalated, docLinker},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle(escalation): %v", err)
	}
	multiRes, err := typst.ExportPDF(ctx, multiBundle, typst.Options{SingleDocument: false, CoverDate: "2026-12-18"}, resolver, compiler)
	if err != nil {
		t.Fatalf("ExportPDF escalation failed: %v", err)
	}
	if !bytes.HasPrefix(multiRes.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid escalated PDF")
	}
	if !hasWarningForDoc(multiRes.Warnings, coreapi.ExportWarningRenderDocumentDegraded, "doc-escalated") {
		t.Fatalf("expected render_document_degraded on doc-escalated, got %+v", multiRes.Warnings)
	}
	if hasWarningForDoc(multiRes.Warnings, coreapi.ExportWarningRenderDocumentDegraded, "doc-linker") ||
		hasWarningForDoc(multiRes.Warnings, coreapi.ExportWarningRenderBlockDegraded, "doc-linker") {
		t.Fatalf("healthy doc-linker must not be degraded: %+v", multiRes.Warnings)
	}
	assertNoInternalTermsInWarnings(t, multiRes.Warnings)
}

func TestTypstLargeSpace225DocsMultiFaultInjectionAcceptance(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	compiler := requireRealTypstCompiler(t, 4*time.Minute)

	const totalDocs = 225
	attBytes := []byte("%PDF-1.4\n%225-doc-space-unique-attachment-marker\n")
	pngBytes := makeInlinePNG(24, 24)

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "ast-att-shared":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "handbook-appendix.pdf", MediaType: "application/pdf",
					ByteSize: int64(len(attBytes)), Data: attBytes,
				}, nil
			case "ast-ok-png":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "ok.png", MediaType: "image/png",
					ByteSize: int64(len(pngBytes)), Data: pngBytes,
				}, nil
			case "ast-zero-svg":
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "zero.svg", MediaType: "image/svg+xml",
					ByteSize: int64(len(zeroDimInvalidSVG)), Data: zeroDimInvalidSVG,
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
	}

	// Build 225 documents across 9 folders (with nested child documents).
	// Inject 4 distinct document faults (< circuit breaker limit 20):
	//   - doc-001 (index 0): escalates to render_document_degraded AND is the FIRST doc referencing ast-att-shared!
	//   - doc-050 (index 49): runtime-broken mitex block -> render_block_degraded (linked by doc-051)
	//   - doc-120 (index 119): runtime-broken mitex array block -> render_block_degraded
	//   - doc-180 (index 179): non-traced zero-dim SVG image -> binary search + render_block_degraded
	// Also inject a complex cross-table.header rowspan/colspan table into doc-010 (compiles cleanly without degradation).
	docs := make([]*transfer.TreeNodeInput, 0, totalDocs)
	for i := 0; i < totalDocs; i++ {
		docID := fmt.Sprintf("doc-%03d", i+1)
		title := fmt.Sprintf("手册章节 %03d", i+1)
		var content []any

		switch i {
		case 0:
			// First doc references attachment and has 5 bad mitex + 1 bad zero-dim SVG -> document-level fallback.
			content = []any{
				map[string]any{"type": "attachment", "id": "att-first", "attrs": map[string]any{"assetId": "ast-att-shared"}},
				runtimeBrokenMitexBlock("m1"),
				runtimeBrokenMitexBlock("m2"),
				runtimeBrokenMitexBlock("m3"),
				runtimeBrokenMitexBlock("m4"),
				runtimeBrokenMitexBlock("m5"),
				map[string]any{"type": "image", "id": "img-bad-1", "attrs": map[string]any{"assetId": "ast-zero-svg", "altText": "BadHero"}},
				paraBlock("doc1-target", "First doc plain text survived"),
			}
		case 9:
			// Complex table with header rowspan clamp + body colspan collision (Phase 1 ensures zero compile failure).
			tbl := kdocTableBody(
				[]any{
					kdocTableCell("tableHeader", "h1", map[string]any{"rowspan": float64(4)}, "HeaderSpan"),
					kdocTableCell("tableHeader", "h2", nil, "Col2"),
				},
				[]any{
					kdocTableCell("tableCell", "b1", nil, "Body1"),
					kdocTableCell("tableCell", "b2", map[string]any{"rowspan": float64(2)}, "BodySpan"),
				},
				[]any{
					kdocTableCell("tableCell", "b3", map[string]any{"colspan": float64(2)}, "Collide"),
				},
			)["content"].([]any)[0]
			content = []any{paraBlock("p10", "Complex table doc"), tbl}
		case 49:
			content = []any{
				paraBlock("doc50-target", "Surviving sibling block in doc-050"),
				runtimeBrokenMitexBlock("bad-mitex-50"),
			}
		case 50:
			// Cross-doc links targeting both degraded block (doc-050) and degraded doc (doc-001).
			content = []any{
				map[string]any{
					"type": "paragraph", "id": "p51-links",
					"content": []any{
						map[string]any{"type": "text", "text": "Link degraded doc block", "marks": []any{map[string]any{
							"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-d1", "documentId": "doc-001", "blockId": "doc1-target"},
						}}},
						map[string]any{"type": "text", "text": " | Link doc50 target", "marks": []any{map[string]any{
							"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-d50", "documentId": "doc-050", "blockId": "doc50-target"},
						}}},
					},
				},
			}
		case 119:
			content = []any{
				paraBlock("p120-ok", "Before bad array formula"),
				map[string]any{"type": "mathBlock", "id": "bad-arr-120", "attrs": map[string]any{"latex": `\begin{array}{z} 1 & 2 \end{array}`}},
			}
		case 179:
			content = []any{
				paraBlock("p180-ok", "Before zero-dim SVG"),
				map[string]any{"type": "image", "id": "bad-svg-180", "attrs": map[string]any{"assetId": "ast-zero-svg", "altText": "ZeroSVG"}},
			}
		default:
			content = []any{
				map[string]any{"type": "heading", "id": "h-sub", "attrs": map[string]any{"level": float64(2)}, "content": []any{map[string]any{"type": "text", "text": "Sub " + docID}}},
				paraBlock("p-body", "Healthy content for "+docID+" with 1. ordered text."),
			}
		}
		node := simpleDocNode(docID, title, content)
		node.Position = i + 1
		docs = append(docs, node)
	}

	roots := make([]*transfer.TreeNodeInput, 0, 9)
	for f := 0; f < 9; f++ {
		chunk := docs[f*25 : (f+1)*25]
		// Nest 2 child documents under the first doc of each folder to exercise tree outline depth.
		chunk[0].Children = []*transfer.TreeNodeInput{chunk[1], chunk[2]}
		fldChildren := append([]*transfer.TreeNodeInput{chunk[0]}, chunk[3:]...)
		roots = append(roots, &transfer.TreeNodeInput{
			ID: fmt.Sprintf("fld-%02d", f+1), Kind: transfer.NodeKindFolder,
			Title: fmt.Sprintf("第 %d 章", f+1), Position: f + 1, Children: fldChildren,
		})
	}

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID: "sp-225", SpaceName: "225-Doc Enterprise Space", ProjectName: "DocFabric",
		Locale: "zh-CN", ContentMode: transfer.ContentModeApproved, Roots: roots,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle(225): %v", err)
	}
	if bundle.DocumentCount != totalDocs {
		t.Fatalf("expected %d documents, got %d", totalDocs, bundle.DocumentCount)
	}

	res, err := typst.ExportPDF(ctx, bundle, typst.Options{
		SingleDocument: false,
		CoverDate:      "2026-12-18",
		CoverImageAsset: &transfer.ExportAsset{
			AssetID: "ast-bad-cover", Filename: "bad-cover.svg", MediaType: "image/svg+xml", Data: zeroDimInvalidSVG,
		},
		PdfOptions: &coreapi.PdfOptions{
			IncludeCover:   ptrBool(true),
			IncludeToc:     ptrBool(true),
			NumberSections: ptrBool(true),
		},
	}, resolver, compiler)
	if err != nil {
		t.Fatalf("ExportPDF(225 docs with multi-faults) failed: %v", err)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) || len(res.PDF) < 10000 {
		t.Fatalf("expected valid large PDF output, got %d bytes", len(res.PDF))
	}
	if !bytes.Contains(res.PDF, []byte("EmbeddedFiles")) {
		t.Fatalf("expected centralized #pdf.attach in main.typ to preserve EmbeddedFiles even after doc-001 degraded")
	}
	if !bytes.Contains(res.PDF, []byte("/Outlines")) {
		t.Fatalf("expected PDF bookmarks/outlines preserved across 225-doc space")
	}

	if !hasWarningForDoc(res.Warnings, coreapi.ExportWarningImageUnavailable, "") {
		t.Fatalf("expected image_unavailable warning for bad cover")
	}
	docDegraded := docIDsInWarning(res.Warnings, coreapi.ExportWarningRenderDocumentDegraded)
	if len(docDegraded) != 1 || !docDegraded["doc-001"] {
		t.Fatalf("expected only doc-001 in render_document_degraded, got %v", docDegraded)
	}
	blkDegraded := docIDsInWarning(res.Warnings, coreapi.ExportWarningRenderBlockDegraded)
	if len(blkDegraded) != 3 || !blkDegraded["doc-050"] || !blkDegraded["doc-120"] || !blkDegraded["doc-180"] {
		t.Fatalf("expected exactly doc-050, doc-120, doc-180 in render_block_degraded, got %v (all warnings=%+v)", blkDegraded, res.Warnings)
	}
	if len(res.Diagnostics) < 5 {
		t.Fatalf("expected >= 5 detailed diagnostics (cover + 4 docs), got %+v", res.Diagnostics)
	}
	assertNoInternalTermsInWarnings(t, res.Warnings)
}

func TestTypstCircuitBreakerFormulaAndRealCompileEnforcement(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// Verify circuit breaker formula min(20, max(5, totalDocs/10)) (single doc = 1).
	for _, tc := range []struct {
		total  int
		single bool
		want   int
	}{
		{total: 1, single: true, want: 1},
		{total: 1, single: false, want: 1},
		{total: 5, single: false, want: 5},
		{total: 20, single: false, want: 5},
		{total: 50, single: false, want: 5},
		{total: 100, single: false, want: 10},
		{total: 200, single: false, want: 20},
		{total: 220, single: false, want: 20},
		{total: 500, single: false, want: 20},
	} {
		if got := typst.MaxDegradedDocsLimitForTest(tc.total, tc.single); got != tc.want {
			t.Fatalf("maxDegradedDocsLimit(%d, %v) = %d, want %d", tc.total, tc.single, got, tc.want)
		}
	}

	compiler := requireRealTypstCompiler(t, 2*time.Minute)
	buildDocs := func(totalDocs, badCount int) *transfer.ExportBundle {
		roots := make([]*transfer.TreeNodeInput, 0, totalDocs)
		for i := 0; i < totalDocs; i++ {
			id := fmt.Sprintf("cb-%03d", i+1)
			var content []any
			if i < badCount {
				content = []any{runtimeBrokenMitexBlock("bad-m")}
			} else {
				content = []any{paraBlock("ok-p", "Healthy "+id)}
			}
			n := simpleDocNode(id, "Doc "+id, content)
			n.Position = i + 1
			roots = append(roots, n)
		}
		b, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
			SpaceID: "sp-cb", SpaceName: "CB Space", ProjectName: "DocFabric",
			Locale: "zh-CN", ContentMode: transfer.ContentModeApproved, Roots: roots,
		}, nil)
		if err != nil {
			t.Fatalf("BuildSpaceBundle(%d,%d): %v", totalDocs, badCount, err)
		}
		return b
	}

	// 20-doc space (limit=5): 5 bad docs succeeds.
	res5, err := typst.ExportPDF(ctx, buildDocs(20, 5), typst.Options{SingleDocument: false, CoverDate: "2026-12-18"}, nil, compiler)
	if err != nil {
		t.Fatalf("expected 5 bad docs out of 20 (limit=5) to succeed, got %v", err)
	}
	if !bytes.HasPrefix(res5.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid PDF for 5/20 degraded")
	}

	// 20-doc space (limit=5): 6 bad docs exceeds circuit breaker -> ErrRenderFailed.
	_, err6 := typst.ExportPDF(ctx, buildDocs(20, 6), typst.Options{SingleDocument: false, CoverDate: "2026-12-18"}, nil, compiler)
	if !errors.Is(err6, typst.ErrRenderFailed) {
		t.Fatalf("expected ErrRenderFailed when 6/20 exceeds limit 5, got %v", err6)
	}

	// 220-doc space (limit=20): 25 bad docs exceeds circuit breaker -> ErrRenderFailed.
	_, err220 := typst.ExportPDF(ctx, buildDocs(220, 25), typst.Options{SingleDocument: false, CoverDate: "2026-12-18"}, nil, compiler)
	if !errors.Is(err220, typst.ErrRenderFailed) {
		t.Fatalf("expected ErrRenderFailed when 25/220 exceeds limit 20, got %v", err220)
	}
}

func TestTypstDegradationPermissionLocaleApprovedInvariants(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	compiler := requireRealTypstCompiler(t, 90*time.Second)

	const (
		secretDocTitle    = "SECRET_UNREADABLE_DOC_TITLE_999"
		secretDocBody     = "SECRET_UNREADABLE_DOC_BODY_999"
		secretRefTarget   = "SECRET_UNAUTH_REF_TARGET_888"
		secretDraftBody   = "SECRET_UNAPPROVED_DRAFT_777"
		secretEnglishBody = "SECRET_WRONG_LOCALE_ENGLISH_666"
	)

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			if assetID == "ast-zero-svg" {
				return &transfer.ExportAsset{
					AssetID: assetID, Filename: "zero.svg", MediaType: "image/svg+xml",
					ByteSize: int64(len(zeroDimInvalidSVG)), Data: zeroDimInvalidSVG,
				}, nil
			}
			return nil, os.ErrNotExist
		},
		DocumentRef: func(_ context.Context, docID, blockID string) (*transfer.DocumentRefContent, error) {
			return nil, os.ErrPermission
		},
	}

	// 1. Readable doc that escalates to document-level fallback while containing an unauthorized documentRef.
	docEscalated := simpleDocNode("doc-visible-esc", "Visible Escalated", []any{
		runtimeBrokenMitexBlock("m1"),
		runtimeBrokenMitexBlock("m2"),
		runtimeBrokenMitexBlock("m3"),
		runtimeBrokenMitexBlock("m4"),
		runtimeBrokenMitexBlock("m5"),
		map[string]any{"type": "image", "id": "img-bad", "attrs": map[string]any{"assetId": "ast-zero-svg", "altText": "BadImg"}},
		paraBlock("p-ok", "VISIBLE_ZH_APPROVED_CONTENT"),
		map[string]any{"type": "documentRef", "id": "ref-unauth", "attrs": map[string]any{"documentId": "doc-unreadable", "blockId": "b-secret"}},
	})
	// 2. Unreadable doc (must be silently dropped from PDF, warnings, diagnostics).
	docUnreadable := simpleDocNode("doc-unreadable", secretDocTitle, []any{paraBlock("b-secret", secretDocBody)})
	docUnreadable.Readable = false
	docUnreadable.Position = 2
	// 3. Readable doc without approved revision in ContentModeApproved (draft body must never leak).
	docNoApproved := simpleDocNode("doc-no-app", "Unapproved Doc", []any{paraBlock("p-draft", secretDraftBody)})
	docNoApproved.HasApprovedRevision = false
	docNoApproved.Content = nil
	docNoApproved.Position = 3
	// 4. Readable doc missing target locale zh-CN (other locale body must never leak).
	docMissingLocale := simpleDocNode("doc-no-loc", "Missing Locale Doc", []any{paraBlock("p-en", secretEnglishBody)})
	docMissingLocale.HasLocale = false
	docMissingLocale.HasApprovedRevision = false
	docMissingLocale.Content = nil
	docMissingLocale.Position = 4

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID: "sp-perm", SpaceName: "Permission & Locale Invariants", ProjectName: "DocFabric",
		Locale: "zh-CN", ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{docEscalated, docUnreadable, docNoApproved, docMissingLocale},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}
	// Extra defense: confirm even if a node carried unauthorized metadata, Unavailable=true masks it in plain-text fallback.
	for i := range bundle.OrderedDocs[0].ResolvedBlocks {
		if bundle.OrderedDocs[0].ResolvedBlocks[i].ID == "ref-unauth" {
			bundle.OrderedDocs[0].ResolvedBlocks[i].DocumentRefTitle = secretRefTarget
			bundle.OrderedDocs[0].ResolvedBlocks[i].DocumentRefBlocks = []transfer.ResolvedBlock{
				{Type: "paragraph", ID: "leaked", Inlines: []transfer.ResolvedInline{{Type: "text", Text: secretRefTarget}}},
			}
		}
	}

	res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: false, CoverDate: "2026-12-18"}, resolver, compiler)
	if err != nil {
		t.Fatalf("ExportPDF permission/locale invariants failed: %v", err)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid %%PDF- output")
	}

	// Verify PDF text content via pdftotext when available, and also scan raw PDF + warnings + diagnostics.
	var extractedText string
	if pdftotextPath, lookErr := exec.LookPath("pdftotext"); lookErr == nil {
		pdfPath := filepath.Join(t.TempDir(), "perm.pdf")
		if wrErr := os.WriteFile(pdfPath, res.PDF, 0o600); wrErr != nil {
			t.Fatalf("write pdf: %v", wrErr)
		}
		out, _ := exec.Command(pdftotextPath, pdfPath, "-").CombinedOutput()
		extractedText = string(out)
		if !strings.Contains(extractedText, "VISIBLE_ZH_APPROVED_CONTENT") {
			t.Fatalf("expected visible approved zh-CN content in degraded PDF text:\n%s", extractedText)
		}
	}

	for _, secret := range []string{
		secretDocTitle, secretDocBody, "doc-unreadable",
		secretRefTarget, secretDraftBody, secretEnglishBody,
	} {
		if strings.Contains(extractedText, secret) || bytes.Contains(res.PDF, []byte(secret)) {
			t.Fatalf("secret %q leaked into compiled PDF output", secret)
		}
		for _, w := range res.Warnings {
			if strings.Contains(w.Message, secret) {
				t.Fatalf("secret %q leaked into warning message: %+v", secret, w)
			}
			for _, id := range w.DocumentIds {
				if string(id) == "doc-unreadable" {
					t.Fatalf("unreadable doc leaked into warning documentIds: %+v", w)
				}
			}
		}
		for _, d := range res.Diagnostics {
			if d.DocumentID == "doc-unreadable" || strings.Contains(d.Reason, secret) {
				t.Fatalf("secret %q leaked into diagnostics: %+v", secret, d)
			}
		}
	}
	if !hasWarningForDoc(res.Warnings, coreapi.ExportWarningNoApprovedRevision, "doc-no-app") {
		t.Fatalf("expected no_approved_revision for doc-no-app, got %+v", res.Warnings)
	}
	if !hasWarningForDoc(res.Warnings, coreapi.ExportWarningMissingLocale, "doc-no-loc") {
		t.Fatalf("expected missing_locale for doc-no-loc, got %+v", res.Warnings)
	}
	if !hasWarningForDoc(res.Warnings, coreapi.ExportWarningRenderDocumentDegraded, "doc-visible-esc") {
		t.Fatalf("expected render_document_degraded for doc-visible-esc, got %+v", res.Warnings)
	}
	assertNoInternalTermsInWarnings(t, res.Warnings)
}

func ptrBool(v bool) *bool { return &v }
