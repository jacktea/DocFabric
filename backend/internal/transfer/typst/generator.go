// Package typst implements DocFabric's offline Typst PDF publishing engine
// (ADR-061 D1/D4), consuming transfer.ExportBundle directly to generate
// publication-grade PDFs with cover page, running headers/footers, section
// numbering, multi-level real-page-number outlines, PDF bookmarks, internal
// cross-document links, and offline mitex math rendering with safe degradation.
package typst

import (
	"bytes"
	"context"
	_ "embed"
	"fmt"
	"image/png"
	"mime"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"golang.org/x/image/webp"
)

// editorDefaultFontSizePx is the editor's 1rem body baseline (.kdoc-body).
const editorDefaultFontSizePx = 16.0

var hexColorRe = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

//go:embed template.typ
var embeddedTemplate string

// Options controls Typst PDF rendering, mapping directly to
// coreapi.PdfOptions plus resolved presentation metadata.
type Options struct {
	// SingleDocument adjusts defaults when exporting one document rather than
	// a multi-document Space/subtree book (includeCover/includeToc/numberSections/
	// pageBreakPerDocument default to false for single-doc, true for Space books).
	SingleDocument bool
	// PdfOptions holds the OpenAPI PdfOptions overrides.
	PdfOptions *coreapi.PdfOptions
	// CoverLogoAsset is the pre-resolved, permission-checked brand logo asset
	// when PdfOptions.CoverLogoAssetId is set.
	CoverLogoAsset *transfer.ExportAsset
	// CoverImageAsset is the pre-resolved, permission-checked cover hero image
	// asset when PdfOptions.CoverImageAssetId is set.
	CoverImageAsset *transfer.ExportAsset
	// CoverDate overrides the cover footer date string (defaults to UTC YYYY-MM-DD).
	CoverDate string
}

// SourceFile represents one local file written into the Typst sandbox root.
type SourceFile struct {
	// RelPath is a clean POSIX path relative to the sandbox root (e.g. "template.typ", "assets/img.png").
	RelPath string
	Data    []byte
}

// SourcePackage is the complete, self-contained Typst input bundle ready for
// sandboxed `typst compile` execution.
type SourcePackage struct {
	MainTypst string
	Files     []SourceFile
	UsesMitex bool
	Warnings  []coreapi.ExportWarning
}

type resolvedOptions struct {
	template        string
	paper           string
	includeCover    bool
	coverTitle      string
	coverSubtitle   string
	coverLogoPath   string
	coverImagePath  string
	coverFooter     string
	coverDate       string
	locale          string
	includeToc      bool
	tocDepth        int
	numberSections  bool
	pageBreakPerDoc bool
	headerText      string
	footerText      string
	accentColor     string
}

var calloutKinds = map[string]string{
	"info":    "info",
	"tip":     "tip",
	"warning": "warning",
	"danger":  "danger",
}

// Generate builds a complete, injection-safe Typst SourcePackage from a
// resolved transfer.ExportBundle.
func Generate(bundle *transfer.ExportBundle, opts Options) (*SourcePackage, error) {
	if bundle == nil || bundle.DocumentCount == 0 || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}

	ro := resolvePDFOptions(bundle, opts)
	g := &generator{
		bundle:          bundle,
		opts:            opts,
		ro:              ro,
		usedLabels:      make(map[string]bool),
		assetFiles:      make(map[string]string),
		attachmentFiles: make(map[string]string),
		attachedPaths:   make(map[string]bool),
		embeddedDocs:    make(map[string]bool),
		unembeddedDocs:  make(map[string]bool),
		drawingFiles:    make(map[string]string),
		mermaidFiles:    make(map[string]string),
		directBlock:     make(map[string]map[string]bool),
		headingTracker:  transfer.NewHeadingTracker(),
	}

	// Pre-index direct block IDs per document so documentLink can decide whether
	// to target #<blk-...> or fall back to #<doc-...> without dangling labels.
	for _, doc := range bundle.OrderedDocs {
		set := make(map[string]bool)
		collectDirectBlockIDs(doc.ResolvedBlocks, set)
		g.directBlock[doc.DocumentID] = set
	}

	// Stage sandbox files: template.typ + referenced images + optional cover logo.
	files := []SourceFile{
		{RelPath: "template.typ", Data: []byte(embeddedTemplate)},
	}
	for _, assetID := range bundle.AssetOrder {
		asset := bundle.Assets[assetID]
		if asset == nil || len(asset.Data) == 0 {
			continue
		}
		rel, data := prepareSandboxAsset(asset.ZipPath, asset.MediaType, asset.Data)
		g.assetFiles[assetID] = rel
		files = append(files, SourceFile{RelPath: rel, Data: data})
	}
	for _, sha := range bundle.MermaidRenderOrder {
		mr := bundle.MermaidRenders[sha]
		if mr == nil || len(mr.Data) == 0 {
			continue
		}
		short := sha
		if len(short) > 16 {
			short = short[:16]
		}
		rel := path.Join("assets", "mermaid-"+short+".png")
		g.mermaidFiles[sha] = rel
		files = append(files, SourceFile{RelPath: rel, Data: mr.Data})
	}
	for _, drKey := range bundle.DrawingOrder {
		dr := bundle.Drawings[drKey]
		if dr == nil {
			continue
		}
		svgPath := dr.ZipSvgPath
		if svgPath == "" {
			svgPath = transfer.DrawingZipSvgPath(dr.DrawingID, dr.Version)
		}
		if len(dr.SvgData) > 0 && transfer.ValidateDrawingSVG(dr.SvgData) == nil {
			cleanRel, data := prepareSandboxAsset(svgPath, "image/svg+xml", dr.SvgData)
			g.drawingFiles[drKey] = cleanRel
			files = append(files, SourceFile{RelPath: cleanRel, Data: data})
			continue
		}
		if len(dr.PngData) > 0 {
			if cfg, err := png.DecodeConfig(bytes.NewReader(dr.PngData)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
				pngPath := strings.TrimSuffix(svgPath, ".svg") + ".png"
				if pngPath == svgPath {
					pngPath = svgPath + ".png"
				}
				cleanRel, data := prepareSandboxAsset(pngPath, "image/png", dr.PngData)
				g.drawingFiles[drKey] = cleanRel
				files = append(files, SourceFile{RelPath: cleanRel, Data: data})
			}
		}
	}
	stageCoverAsset := func(asset *transfer.ExportAsset, namePrefix string) string {
		if asset == nil || len(asset.Data) == 0 {
			return ""
		}
		if existing, ok := g.assetFiles[asset.AssetID]; ok {
			return existing
		}
		ext := extForAsset(asset.Filename, asset.MediaType)
		rel := path.Join("assets", namePrefix+ext)
		rel, data := prepareSandboxAsset(rel, asset.MediaType, asset.Data)
		files = append(files, SourceFile{RelPath: rel, Data: data})
		return rel
	}
	attachmentDedup := transfer.NewNameDeduplicator()
	var stageAttachments func(docID string, blocks []transfer.ResolvedBlock)
	stageAttachments = func(docID string, blocks []transfer.ResolvedBlock) {
		for _, blk := range blocks {
			if blk.Type == "attachment" {
				if blk.Unavailable || blk.Asset == nil || blk.Asset.MetadataOnly {
					g.unembeddedDocs[docID] = true
				} else {
					key := attachmentAssetKey(blk.Asset)
					if _, exists := g.attachmentFiles[key]; !exists {
						data := blk.Asset.Data
						if len(data) == 0 && blk.Asset.OpenStream != nil {
							if loaded, loadErr := blk.Asset.LoadBytes(context.Background()); loadErr == nil {
								data = loaded
							}
						}
						if len(data) > 0 {
							fallbackExt := attachmentFallbackExt(blk.Asset.MediaType)
							stem := blk.Asset.AssetID
							if stem == "" {
								stem = "attachment"
							}
							sanitized, _ := transfer.SanitizeAssetFilename(blk.Asset.Filename, stem, fallbackExt)
							uniqueName, _ := attachmentDedup.AllocateWithExt(sanitized)
							rel := path.Join("attachments", uniqueName)
							g.attachmentFiles[key] = rel
							files = append(files, SourceFile{RelPath: rel, Data: data})
							g.embeddedDocs[docID] = true
						} else {
							g.attachmentFiles[key] = ""
							g.unembeddedDocs[docID] = true
						}
					} else if g.attachmentFiles[key] != "" {
						g.embeddedDocs[docID] = true
					} else {
						g.unembeddedDocs[docID] = true
					}
				}
			}
			if len(blk.Content) > 0 {
				stageAttachments(docID, blk.Content)
			}
			if len(blk.SnippetBlocks) > 0 {
				stageAttachments(docID, blk.SnippetBlocks)
			}
			if len(blk.DocumentRefBlocks) > 0 {
				stageAttachments(docID, blk.DocumentRefBlocks)
			}
		}
	}
	for _, doc := range bundle.OrderedDocs {
		stageAttachments(doc.DocumentID, doc.ResolvedBlocks)
	}
	ro.coverLogoPath = stageCoverAsset(opts.CoverLogoAsset, "cover-logo")
	ro.coverImagePath = stageCoverAsset(opts.CoverImageAsset, "cover-image")
	g.ro = ro

	var bodyBuf strings.Builder
	if opts.SingleDocument && len(bundle.OrderedDocs) == 1 {
		g.writeSingleDocument(&bodyBuf, bundle.OrderedDocs[0])
	} else {
		g.writeTreeNodes(&bodyBuf, bundle.Nodes, 1)
	}

	var mainBuf strings.Builder
	mainBuf.WriteString("// Generated by DocFabric Typst Publisher (ADR-061)\n")
	if g.usesMitex {
		mainBuf.WriteString(`#import "@preview/mitex:0.2.7": mitex, mi` + "\n")
	}
	mainBuf.WriteString(`#import "template.typ": *` + "\n\n")
	mainBuf.WriteString("#show: docfabric-handbook.with(\n")
	fmt.Fprintf(&mainBuf, "  template: %s,\n", typstString(ro.template))
	fmt.Fprintf(&mainBuf, "  paper: %s,\n", typstString(ro.paper))
	fmt.Fprintf(&mainBuf, "  include-cover: %t,\n", ro.includeCover)
	fmt.Fprintf(&mainBuf, "  cover-title: %s,\n", typstString(ro.coverTitle))
	fmt.Fprintf(&mainBuf, "  cover-subtitle: %s,\n", typstString(ro.coverSubtitle))
	if ro.coverLogoPath != "" {
		fmt.Fprintf(&mainBuf, "  cover-logo: %s,\n", typstString(ro.coverLogoPath))
	} else {
		mainBuf.WriteString("  cover-logo: none,\n")
	}
	if ro.coverImagePath != "" {
		fmt.Fprintf(&mainBuf, "  cover-image: %s,\n", typstString(ro.coverImagePath))
	} else {
		mainBuf.WriteString("  cover-image: none,\n")
	}
	fmt.Fprintf(&mainBuf, "  cover-footer: %s,\n", typstString(ro.coverFooter))
	fmt.Fprintf(&mainBuf, "  cover-date: %s,\n", typstString(ro.coverDate))
	fmt.Fprintf(&mainBuf, "  accent-color: %s,\n", typstString(ro.accentColor))
	fmt.Fprintf(&mainBuf, "  locale: %s,\n", typstString(ro.locale))
	fmt.Fprintf(&mainBuf, "  include-toc: %t,\n", ro.includeToc)
	fmt.Fprintf(&mainBuf, "  toc-depth: %d,\n", ro.tocDepth)
	fmt.Fprintf(&mainBuf, "  number-sections: %t,\n", ro.numberSections)
	fmt.Fprintf(&mainBuf, "  header-text: %s,\n", typstString(ro.headerText))
	fmt.Fprintf(&mainBuf, "  footer-text: %s,\n", typstString(ro.footerText))
	mainBuf.WriteString(")\n\n")
	mainBuf.WriteString(bodyBuf.String())

	pkgWarnings := make([]coreapi.ExportWarning, 0, len(bundle.Warnings))
	for _, w := range bundle.Warnings {
		if w.Code == coreapi.ExportWarningAttachmentMetadataOnly && len(w.DocumentIds) > 0 {
			remaining := make([]coreapi.Id, 0, len(w.DocumentIds))
			for _, id := range w.DocumentIds {
				docID := string(id)
				if !g.embeddedDocs[docID] || g.unembeddedDocs[docID] {
					remaining = append(remaining, id)
				}
			}
			if len(remaining) == 0 {
				continue
			}
			copied := w
			copied.DocumentIds = remaining
			pkgWarnings = append(pkgWarnings, copied)
			continue
		}
		pkgWarnings = append(pkgWarnings, w)
	}

	return &SourcePackage{
		MainTypst: mainBuf.String(),
		Files:     files,
		UsesMitex: g.usesMitex,
		Warnings:  pkgWarnings,
	}, nil
}

func resolvePDFOptions(bundle *transfer.ExportBundle, opts Options) resolvedOptions {
	isSingle := opts.SingleDocument
	ro := resolvedOptions{
		template:        string(coreapi.TechnicalHandbook),
		paper:           "a4",
		includeCover:    !isSingle,
		includeToc:      !isSingle,
		tocDepth:        3,
		numberSections:  !isSingle,
		pageBreakPerDoc: !isSingle,
		coverDate:       opts.CoverDate,
		locale:          typstLangCode(bundle.Locale),
	}
	if ro.coverDate == "" {
		ro.coverDate = time.Now().UTC().Format("2006-01-02")
	}
	if isSingle && len(bundle.OrderedDocs) > 0 {
		ro.coverTitle = bundle.OrderedDocs[0].Title
	} else {
		ro.coverTitle = bundle.SpaceName
	}
	if ro.coverTitle == "" {
		ro.coverTitle = "DocFabric Document"
	}
	ro.coverSubtitle = bundle.ProjectName

	p := opts.PdfOptions
	if p == nil {
		return ro
	}
	if p.Template != nil && p.Template.Valid() {
		ro.template = string(*p.Template)
	}
	if p.PaperSize != nil && *p.PaperSize == coreapi.Letter {
		ro.paper = "us-letter"
	}
	if p.IncludeCover != nil {
		ro.includeCover = *p.IncludeCover
	}
	if p.CoverTitle.IsSpecified() && !p.CoverTitle.IsNull() {
		if t := strings.TrimSpace(p.CoverTitle.MustGet()); t != "" {
			ro.coverTitle = t
		}
	}
	if p.CoverSubtitle.IsSpecified() {
		if p.CoverSubtitle.IsNull() {
			ro.coverSubtitle = ""
		} else {
			ro.coverSubtitle = strings.TrimSpace(p.CoverSubtitle.MustGet())
		}
	}
	if p.CoverFooterText.IsSpecified() && !p.CoverFooterText.IsNull() {
		ro.coverFooter = strings.TrimSpace(p.CoverFooterText.MustGet())
	}
	if p.IncludeToc != nil {
		ro.includeToc = *p.IncludeToc
	}
	if p.TocDepth != nil && *p.TocDepth >= 1 && *p.TocDepth <= 4 {
		ro.tocDepth = *p.TocDepth
	}
	if p.NumberSections != nil {
		ro.numberSections = *p.NumberSections
	}
	if p.PageBreakPerDocument != nil {
		ro.pageBreakPerDoc = *p.PageBreakPerDocument
	}
	if p.HeaderText.IsSpecified() && !p.HeaderText.IsNull() {
		ro.headerText = strings.TrimSpace(p.HeaderText.MustGet())
	}
	if p.FooterText.IsSpecified() && !p.FooterText.IsNull() {
		ro.footerText = strings.TrimSpace(p.FooterText.MustGet())
	}
	if p.AccentColor.IsSpecified() && !p.AccentColor.IsNull() {
		if c := strings.TrimSpace(p.AccentColor.MustGet()); hexColorRe.MatchString(c) {
			ro.accentColor = strings.ToUpper(c)
		}
	}
	return ro
}

func typstLangCode(locale string) string {
	switch transfer.PrimaryLanguageSubtag(locale) {
	case "zh":
		return "zh"
	case "ja":
		return "ja"
	case "ko":
		return "ko"
	case "fr":
		return "fr"
	case "de":
		return "de"
	case "es":
		return "es"
	case "en":
		return "en"
	default:
		return "en"
	}
}

func prepareSandboxAsset(relPath, mediaType string, data []byte) (string, []byte) {
	clean := path.Clean(strings.TrimPrefix(relPath, "/"))
	if clean == "." || strings.HasPrefix(clean, "..") {
		clean = "assets/asset.bin"
	}
	ext := strings.ToLower(path.Ext(clean))
	// Transcode WebP to PNG so Typst renders it reliably regardless of decoder support.
	if ext == ".webp" || strings.EqualFold(mediaType, "image/webp") {
		if img, err := webp.Decode(bytes.NewReader(data)); err == nil {
			var buf bytes.Buffer
			if err := png.Encode(&buf, img); err == nil {
				clean = strings.TrimSuffix(clean, ext) + ".png"
				return clean, buf.Bytes()
			}
		}
	}
	return clean, data
}

func extForAsset(filename, mediaType string) string {
	if ext := strings.ToLower(path.Ext(filename)); ext != "" {
		return ext
	}
	switch strings.ToLower(mediaType) {
	case "image/png":
		return ".png"
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	case "image/svg+xml":
		return ".svg"
	case "image/webp":
		return ".png"
	default:
		return ".png"
	}
}

type generator struct {
	bundle             *transfer.ExportBundle
	opts               Options
	ro                 resolvedOptions
	usesMitex          bool
	hasEmittedDoc      bool
	inFreshFolderGroup bool
	usedLabels         map[string]bool
	assetFiles         map[string]string
	attachmentFiles    map[string]string
	attachedPaths      map[string]bool
	embeddedDocs       map[string]bool
	unembeddedDocs     map[string]bool
	drawingFiles       map[string]string
	mermaidFiles       map[string]string
	directBlock        map[string]map[string]bool
	headingTracker     *transfer.HeadingTracker
}

func attachmentAssetKey(asset *transfer.ExportAsset) string {
	if asset == nil {
		return ""
	}
	if asset.AssetID != "" {
		return "id:" + asset.AssetID
	}
	return fmt.Sprintf("ptr:%p", asset)
}

func attachmentFallbackExt(mediaType string) string {
	clean := sanitizeTypstMimeType(mediaType)
	switch clean {
	case "application/pdf":
		return ".pdf"
	case "application/zip":
		return ".zip"
	case "text/plain":
		return ".txt"
	case "text/markdown":
		return ".md"
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	case "image/svg+xml":
		return ".svg"
	}
	return ""
}

func sanitizeTypstMimeType(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, _, err := mime.ParseMediaType(trimmed)
	if err != nil {
		return ""
	}
	if !strings.Contains(parsed, "/") || strings.ContainsAny(parsed, " \t\r\n") {
		return ""
	}
	return parsed
}

func (g *generator) claimLabel(candidate string) (string, bool) {
	if candidate == "" || g.usedLabels[candidate] {
		return "", false
	}
	g.usedLabels[candidate] = true
	return candidate, true
}

func (g *generator) t(zh, en string) string {
	if g.ro.locale == "zh" {
		return zh
	}
	return en
}

func (g *generator) writeSingleDocument(b *strings.Builder, doc *transfer.ExportNode) {
	if doc == nil {
		return
	}
	g.headingTracker = transfer.NewHeadingTracker()
	docLbl := docLabel(doc.DocumentID)
	if !g.ro.includeCover && doc.Title != "" && !startsWithH1(doc.ResolvedBlocks) {
		fmt.Fprintf(b, "#heading(level: 1)[%s]", escapeTypstMarkup(doc.Title))
		if lbl, ok := g.claimLabel(docLbl); ok {
			fmt.Fprintf(b, " <%s>", lbl)
		}
		b.WriteString("\n\n")
	} else if lbl, ok := g.claimLabel(docLbl); ok {
		fmt.Fprintf(b, "#metadata(\"doc\") <%s>\n\n", lbl)
	}
	g.writeBlocks(b, doc, doc.ResolvedBlocks, renderCtx{headingOffset: 0, allowLabels: true})
}

func (g *generator) writeTreeNodes(b *strings.Builder, nodes []*transfer.ExportNode, depth int) {
	for _, n := range nodes {
		if n == nil {
			continue
		}
		if n.Kind == transfer.NodeKindFolder {
			if g.ro.pageBreakPerDoc && g.hasEmittedDoc && !g.inFreshFolderGroup {
				b.WriteString("#pagebreak(weak: true)\n\n")
			}
			title := n.Title
			if title == "" {
				title = n.Slug
			}
			if title == "" {
				title = "Section"
			}
			fmt.Fprintf(b, "#heading(level: %d)[%s]", max(1, depth), escapeTypstMarkup(title))
			if lbl, ok := g.claimLabel(folderLabel(n.ID)); ok {
				fmt.Fprintf(b, " <%s>", lbl)
			}
			b.WriteString("\n\n")
			g.inFreshFolderGroup = true
			g.writeTreeNodes(b, n.Children, depth+1)
			continue
		}

		// Document node: start on a fresh page when enabled (unless we are
		// directly under a newly emitted folder heading with no prior body),
		// then emit the document heading at tree depth and offset internal headings.
		if g.ro.pageBreakPerDoc && g.hasEmittedDoc && !g.inFreshFolderGroup {
			b.WriteString("#pagebreak(weak: true)\n\n")
		}
		title := n.Title
		if title == "" {
			title = n.Slug
		}
		if title == "" {
			title = n.DocumentID
		}
		fmt.Fprintf(b, "#heading(level: %d)[%s]", max(1, depth), escapeTypstMarkup(title))
		if lbl, ok := g.claimLabel(docLabel(n.DocumentID)); ok {
			fmt.Fprintf(b, " <%s>", lbl)
		}
		b.WriteString("\n\n")
		g.headingTracker = transfer.NewHeadingTracker()
		g.writeBlocks(b, n, n.ResolvedBlocks, renderCtx{headingOffset: depth, allowLabels: true})
		g.hasEmittedDoc = true
		g.inFreshFolderGroup = false

		if len(n.Children) > 0 {
			g.writeTreeNodes(b, n.Children, depth+1)
		}
	}
}

type renderCtx struct {
	headingOffset  int
	allowLabels    bool
	inTableCell    bool
	containerDepth int
}

func (c renderCtx) enterContainer() renderCtx {
	next := c
	next.containerDepth++
	return next
}

func (c renderCtx) enterTableCell() renderCtx {
	next := c
	next.inTableCell = true
	return next
}

func (g *generator) writeBlocks(b *strings.Builder, doc *transfer.ExportNode, blocks []transfer.ResolvedBlock, ctx renderCtx) {
	for _, blk := range blocks {
		g.writeBlock(b, doc, blk, ctx)
	}
}

func (g *generator) writeBlock(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ctx renderCtx) {
	switch blk.Type {
	case "heading":
		numLabel := g.headingTracker.NextForBlock(blk)
		kdocLevel := clamp(intAttr(blk.Attrs, "level", 2), 1, 6)
		align, _ := blk.Attrs["align"].(string)
		indentLevel := intAttr(blk.Attrs, "indent", 0)
		content := g.renderInlines(doc, blk.Inlines)
		if numLabel != "" {
			prefix := fmt.Sprintf("#text(fill: rgb(\"#64748B\"), weight: \"semibold\")[%s] ", escapeTypstMarkup(numLabel))
			content = prefix + content
		}
		if content == "" {
			content = " "
		}
		if ctx.inTableCell {
			// Render table-cell headings as emphasized bold text instead of native
			// Typst headings so they never pollute outline() TOC or numbering.
			g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
			szEm := 1.0
			switch kdocLevel {
			case 1:
				szEm = 1.35
			case 2:
				szEm = 1.25
			case 3:
				szEm = 1.12
			case 4:
				szEm = 1.05
			}
			expr := fmt.Sprintf("#block(above: 1.05em, below: 1.2em, sticky: true)[#set par(leading: 0.65em); #text(weight: \"bold\", size: %.2fem, fill: rgb(\"#0F172A\"))[%s]]", szEm, content)
			g.writeWithAlignAndIndent(b, expr, align, indentLevel)
			b.WriteString("\n\n")
			return
		}
		effectiveLevel := max(1, ctx.headingOffset+kdocLevel)
		var h strings.Builder
		if numLabel != "" {
			fmt.Fprintf(&h, "#heading(level: %d, numbering: none)[%s]", effectiveLevel, content)
		} else {
			fmt.Fprintf(&h, "#heading(level: %d)[%s]", effectiveLevel, content)
		}
		if ctx.allowLabels && blk.ID != "" {
			if lbl, ok := g.claimLabel(blockLabel(doc.DocumentID, blk.ID)); ok {
				fmt.Fprintf(&h, " <%s>", lbl)
			}
		}
		g.writeWithAlignAndIndent(b, h.String(), align, indentLevel)
		b.WriteString("\n\n")

	case "paragraph":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		align, _ := blk.Attrs["align"].(string)
		indentLevel := intAttr(blk.Attrs, "indent", 0)
		content := g.renderInlines(doc, blk.Inlines)
		if content == "" {
			b.WriteString("#v(0.4em)\n\n")
			return
		}
		g.writeWithAlignAndIndent(b, content, align, indentLevel)
		b.WriteString("\n\n")

	case "blockquote":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		var inner strings.Builder
		g.writeBlocks(&inner, doc, blk.Content, ctx.enterContainer())
		fmt.Fprintf(b, "#df-quote[\n%s]\n\n", strings.TrimSpace(inner.String()))

	case "codeBlock":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		lang, _ := blk.Attrs["language"].(string)
		lang = sanitizeLang(lang)
		var lines []string
		for _, inl := range blk.Inlines {
			if inl.Text != "" {
				lines = append(lines, inl.Text)
			}
		}
		code := wrapCodeLines(strings.Join(lines, "\n"), 88)
		fmt.Fprintf(b, "#df-codeblock(%s, %s)\n\n", typstString(lang), typstString(code))

	case "divider":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		b.WriteString("#line(length: 100%, stroke: 0.75pt + rgb(\"#CBD5E1\"))\n\n")

	case "bulletList":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		g.writeList(b, doc, blk, false, 1, ctx)
		b.WriteByte('\n')

	case "orderedList":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		start := intAttr(blk.Attrs, "start", 1)
		if start < 1 {
			start = 1
		}
		g.writeList(b, doc, blk, true, start, ctx)
		b.WriteByte('\n')

	case "taskList":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		g.writeTaskList(b, doc, blk, ctx)
		b.WriteByte('\n')

	case "drawingBlock":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		g.writeDrawingBlock(b, doc, blk, ctx)

	case "image":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		g.writeImage(b, blk, ctx)

	case "attachment":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		if blk.Unavailable || blk.Asset == nil {
			fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("附件", "Attachment")), escapeTypstMarkup(g.t("附件不可用", "Attachment unavailable")))
			return
		}
		key := attachmentAssetKey(blk.Asset)
		if relPath, ok := g.attachmentFiles[key]; ok && relPath != "" && !g.attachedPaths[relPath] {
			g.attachedPaths[relPath] = true
			args := []string{typstString(relPath)}
			if desc := strings.TrimSpace(blk.Asset.Filename); desc != "" {
				args = append(args, "description: "+typstString(desc))
			}
			if mimeType := sanitizeTypstMimeType(blk.Asset.MediaType); mimeType != "" {
				args = append(args, "mime-type: "+typstString(mimeType))
			}
			args = append(args, `relationship: "supplement"`)
			fmt.Fprintf(b, "#pdf.attach(%s)\n", strings.Join(args, ", "))
		}
		fmt.Fprintf(b, "#df-card(%s, [#raw(%s, block: false); (%s, %s)])\n\n",
			typstString(g.t("附件", "Attachment")),
			typstString(blk.Asset.Filename),
			escapeTypstMarkup(blk.Asset.MediaType),
			escapeTypstMarkup(formatByteSize(blk.Asset.ByteSize)),
		)

	case "table":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		g.writeTable(b, doc, blk, ctx.enterContainer())

	case "callout":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		kind, _ := blk.Attrs["kind"].(string)
		k, ok := calloutKinds[kind]
		if !ok {
			k = "info"
		}
		var inner strings.Builder
		g.writeBlocks(&inner, doc, blk.Content, ctx.enterContainer())
		docLocale := strings.TrimSpace(doc.Locale)
		if docLocale != "" && typstLangCode(docLocale) != g.ro.locale {
			fmt.Fprintf(b, "#df-callout(%s, title: %s, [\n%s\n])\n\n", typstString(k), typstString(transfer.CalloutLabel(k, docLocale)), strings.TrimSpace(inner.String()))
		} else {
			fmt.Fprintf(b, "#df-callout(%s, [\n%s\n])\n\n", typstString(k), strings.TrimSpace(inner.String()))
		}

	case "steps":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		childCtx := ctx.enterContainer()
		for idx, step := range blk.Content {
			var inner strings.Builder
			g.writeBlocks(&inner, doc, step.Content, childCtx)
			bodyStr := strings.TrimSpace(inner.String())
			if bodyStr == "" {
				bodyStr = fmt.Sprintf(g.t("步骤 %d", "Step %d"), idx+1)
			}
			fmt.Fprintf(b, "#df-step(%d, [\n%s\n])\n\n", idx+1, bodyStr)
		}

	case "tabs":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		childCtx := ctx.enterContainer()
		for _, tab := range blk.Content {
			label, _ := tab.Attrs["label"].(string)
			if strings.TrimSpace(label) == "" {
				label = "Tab"
			}
			var inner strings.Builder
			g.writeBlocks(&inner, doc, tab.Content, childCtx)
			fmt.Fprintf(b, "#df-tab(%s, [\n%s\n])\n\n", typstString(label), strings.TrimSpace(inner.String()))
		}

	case "details":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		summary, _ := blk.Attrs["summary"].(string)
		if strings.TrimSpace(summary) == "" {
			summary = g.t("详情", "Details")
		}
		var inner strings.Builder
		g.writeBlocks(&inner, doc, blk.Content, ctx.enterContainer())
		fmt.Fprintf(b, "#df-details(%s, [\n%s\n])\n\n", typstString(summary), strings.TrimSpace(inner.String()))

	case "snippetRef":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		if blk.Unavailable {
			fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("引用片段", "Snippet")), escapeTypstMarkup(g.t("引用片段不可用", "Snippet unavailable")))
			return
		}
		// Never emit duplicate <blk-...> labels inside expanded snippets.
		snipCtx := ctx
		snipCtx.allowLabels = false
		g.writeBlocks(b, doc, blk.SnippetBlocks, snipCtx)

	case "documentRef":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		if blk.Unavailable || len(blk.DocumentRefBlocks) == 0 {
			fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("文档引用", "Document Reference")), escapeTypstMarkup(g.t("引用内容不可用", "Referenced content unavailable")))
			return
		}
		title := g.t("文档引用", "Document Reference")
		if blk.DocumentRefTitle != "" {
			title = g.t("引用: ", "Reference: ") + blk.DocumentRefTitle
		}
		var inner strings.Builder
		refCtx := ctx
		refCtx.allowLabels = false
		g.writeBlocks(&inner, doc, blk.DocumentRefBlocks, refCtx)
		fmt.Fprintf(b, "#df-card(%s, [\n%s\n])\n\n", typstString(title), strings.TrimSpace(inner.String()))

	case "apiRef":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		apiID, _ := blk.Attrs["apiDefinitionId"].(string)
		opID, _ := blk.Attrs["operationId"].(string)
		var desc string
		if blk.APIInfo != nil {
			title := blk.APIInfo.Title
			if title == "" {
				title = apiID
			}
			if blk.APIInfo.Method != "" && blk.APIInfo.Path != "" {
				desc = fmt.Sprintf("%s (#raw(%s, block: false))", escapeTypstMarkup(title), typstString(blk.APIInfo.Method+" "+blk.APIInfo.Path))
			} else if opID != "" {
				desc = fmt.Sprintf("%s (#raw(%s, block: false))", escapeTypstMarkup(title), typstString(opID))
			} else {
				desc = escapeTypstMarkup(title)
			}
		} else if opID != "" {
			desc = fmt.Sprintf("#raw(%s, block: false)", typstString(apiID+"#"+opID))
		} else {
			desc = fmt.Sprintf("#raw(%s, block: false)", typstString(apiID))
		}
		fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("API 引用", "API Reference")), desc)

	case "embed":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		provider, _ := blk.Attrs["provider"].(string)
		resID, _ := blk.Attrs["resourceId"].(string)
		switch provider {
		case "youtube":
			href := "https://www.youtube.com/watch?v=" + resID
			fmt.Fprintf(b, "#df-card(%s, [#link(%s)[%s]])\n\n", typstString(g.t("YouTube 视频", "YouTube Video")), typstString(href), escapeTypstMarkup(href))
		case "vimeo":
			href := "https://vimeo.com/" + resID
			fmt.Fprintf(b, "#df-card(%s, [#link(%s)[%s]])\n\n", typstString(g.t("Vimeo 视频", "Vimeo Video")), typstString(href), escapeTypstMarkup(href))
		default:
			fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("嵌入内容", "Embed")), escapeTypstMarkup(g.t("嵌入内容不可用", "Embed unavailable")))
		}

	case "mathBlock":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		latex, _ := blk.Attrs["latex"].(string)
		align, _ := blk.Attrs["align"].(string)
		if ok, _ := isSupportedMitexLatex(latex); ok {
			g.usesMitex = true
			expr := fmt.Sprintf("mitex(%s)", typstString(strings.TrimSpace(latex)))
			switch align {
			case "left":
				fmt.Fprintf(b, "#df-math-block(left, %s)\n\n", expr)
			case "right":
				fmt.Fprintf(b, "#df-math-block(right, %s)\n\n", expr)
			default:
				fmt.Fprintf(b, "#df-math-block(center, %s)\n\n", expr)
			}
			return
		}
		if g.bundle != nil {
			g.bundle.AddWarning(coreapi.ExportWarningMathDegraded, "complex mathBlock degraded to monospace box in PDF", doc.DocumentID)
		}
		fmt.Fprintf(b, "#df-codebox(%s, %s)\n\n", typstString(g.t("LaTeX 公式源码", "LaTeX Formula Source")), typstString(strings.TrimSpace(latex)))

	case "mermaidBlock":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		if blk.MermaidRender != nil {
			if rel, ok := g.mermaidFiles[blk.MermaidRender.CodeSha256]; ok && rel != "" {
				g.writeMermaidImage(b, blk, rel, ctx)
				return
			}
		}
		code, _ := blk.Attrs["code"].(string)
		if g.bundle != nil {
			g.bundle.AddWarning(coreapi.ExportWarningMermaidDegraded, "mermaidBlock exported as monospace diagram source card in PDF", doc.DocumentID)
		}
		fmt.Fprintf(b, "#df-codebox(%s, %s)\n\n", typstString(g.t("Mermaid 图表源码", "Mermaid Diagram Source")), typstString(strings.TrimRight(code, "\n")))

	case "columns":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		cols := make([]transfer.ResolvedBlock, 0, len(blk.Content))
		for _, c := range blk.Content {
			if c.Type == "column" {
				cols = append(cols, c)
			}
		}
		if len(cols) == 0 {
			return
		}
		gapPx := clamp(intAttr(blk.Attrs, "gap", 24), 0, 64)
		gutterPt := float64(gapPx) * 0.75
		trackParts := make([]string, 0, len(cols))
		for _, c := range cols {
			if w := intAttr(c.Attrs, "width", 0); w > 0 {
				trackParts = append(trackParts, fmt.Sprintf("%dfr", clamp(w, 10, 90)))
			} else {
				trackParts = append(trackParts, "1fr")
			}
		}
		childCtx := ctx.enterContainer()
		fmt.Fprintf(b, "#block(above: 0.8em, below: 0.9em)[#grid(\n  columns: (%s),\n  column-gutter: %.2fpt,\n  align: top,\n",
			strings.Join(trackParts, ", "), gutterPt)
		for _, col := range cols {
			var inner strings.Builder
			g.writeBlocks(&inner, doc, col.Content, childCtx)
			bodyStr := strings.TrimSpace(inner.String())
			if bodyStr == "" {
				bodyStr = " "
			}
			fmt.Fprintf(b, "  [\n%s\n  ],\n", bodyStr)
		}
		b.WriteString(")]\n\n")

	default:
		if len(blk.Content) > 0 {
			g.writeBlocks(b, doc, blk.Content, ctx)
		}
	}
}

func (g *generator) emitBlockAnchor(b *strings.Builder, doc *transfer.ExportNode, blockID string, allowLabels bool) {
	if !allowLabels || doc == nil || blockID == "" {
		return
	}
	if lbl, ok := g.claimLabel(blockLabel(doc.DocumentID, blockID)); ok {
		fmt.Fprintf(b, "#metadata(\"blk\") <%s>\n", lbl)
	}
}

func (g *generator) writeWithAlignAndIndent(b *strings.Builder, expr string, align string, indentLevel int) {
	if indentLevel > 0 {
		expr = fmt.Sprintf("#pad(left: %dpt)[%s]", indentLevel*16, expr)
	}
	switch align {
	case "center":
		fmt.Fprintf(b, "#align(center)[%s]", expr)
	case "right":
		fmt.Fprintf(b, "#align(right)[%s]", expr)
	case "left":
		fmt.Fprintf(b, "#align(left)[%s]", expr)
	default:
		b.WriteString(expr)
	}
}

func (g *generator) writeList(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ordered bool, start int, ctx renderCtx) {
	if len(blk.Content) == 0 {
		return
	}
	if ordered {
		fmt.Fprintf(b, "#enum(start: %d,\n", start)
	} else {
		b.WriteString("#list(\n")
	}
	for _, item := range blk.Content {
		var inner strings.Builder
		g.writeBlocks(&inner, doc, item.Content, ctx)
		body := strings.TrimSpace(inner.String())
		if body == "" {
			body = " "
		}
		fmt.Fprintf(b, "  [\n%s\n  ],\n", body)
	}
	b.WriteString(")\n")
}

func (g *generator) writeTaskList(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ctx renderCtx) {
	if len(blk.Content) == 0 {
		return
	}
	b.WriteString("#list(marker: none,\n")
	for _, item := range blk.Content {
		checked, _ := item.Attrs["checked"].(bool)
		boxSym := "☐"
		if checked {
			boxSym = "☑"
		}
		var inner strings.Builder
		g.writeBlocks(&inner, doc, item.Content, ctx)
		body := strings.TrimSpace(inner.String())
		fmt.Fprintf(b, "  [%s %s],\n", boxSym, body)
	}
	b.WriteString(")\n")
}

func (g *generator) writeImage(b *strings.Builder, blk transfer.ResolvedBlock, ctx renderCtx) {
	alt := transfer.EffectiveImageAltText(blk)
	align, _ := blk.Attrs["align"].(string)

	if blk.Unavailable || blk.Asset == nil {
		label := strings.TrimSpace(alt)
		if label == "" {
			label = g.t("图片不可用", "Image unavailable")
		} else {
			label = g.t("图片不可用: ", "Image unavailable: ") + label
		}
		fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("图片", "Image")), escapeTypstMarkup(label))
		return
	}
	relPath, ok := g.assetFiles[blk.Asset.AssetID]
	if !ok || relPath == "" {
		fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("图片", "Image")), escapeTypstMarkup(g.t("图片不可用", "Image unavailable")))
		return
	}

	// KDoc image defaults to left alignment when `align` is omitted.
	typAlign := "left"
	switch align {
	case "left", "center", "right":
		typAlign = align
	}

	reqW := intAttr(blk.Attrs, "width", 0)
	reqH := intAttr(blk.Attrs, "height", 0)
	if ctx.inTableCell || ctx.containerDepth > 0 {
		reqWArg := "none"
		if reqW > 0 {
			reqWArg = fmt.Sprintf("%dpt", min(440, max(24, reqW*3/4)))
		}
		reqHArg := "none"
		if reqH > 0 {
			reqHArg = fmt.Sprintf("%dpt", min(480, max(24, reqH*3/4)))
		}
		capArg := "none"
		if strings.TrimSpace(alt) != "" {
			capArg = fmt.Sprintf("[%s]", escapeTypstMarkup(alt))
		}
		fmt.Fprintf(b, "#df-nested-media(%s, %s, req-w: %s, req-h: %s, caption: %s)\n\n",
			typAlign, typstString(relPath), reqWArg, reqHArg, capArg)
		return
	}

	var imgArgs []string
	imgArgs = append(imgArgs, typstString(relPath))
	if reqW > 0 {
		// Convert CSS px (~96dpi) to pt (~72dpi) capped to page text width (460pt).
		rawWPt := max(24, reqW*3/4)
		wPt := min(460, rawWPt)
		imgArgs = append(imgArgs, fmt.Sprintf("width: %dpt", wPt))
		if reqH > 0 {
			rawHPt := max(24, reqH*3/4)
			hPt := min(620, max(24, rawHPt*wPt/rawWPt))
			imgArgs = append(imgArgs, fmt.Sprintf("height: %dpt", hPt))
		}
	} else {
		imgArgs = append(imgArgs, "width: auto")
		if reqH > 0 {
			hPt := min(620, max(24, reqH*3/4))
			imgArgs = append(imgArgs, fmt.Sprintf("height: %dpt", hPt))
		}
	}
	imgExpr := fmt.Sprintf("box(width: auto, image(%s))", strings.Join(imgArgs, ", "))
	if reqW == 0 && reqH == 0 {
		imgExpr = fmt.Sprintf("box(width: auto, image(%s, fit: \"contain\"))", typstString(relPath))
	}

	if strings.TrimSpace(alt) != "" {
		fmt.Fprintf(b, "#df-figure(%s, %s, [%s])\n\n",
			typAlign, imgExpr, escapeTypstMarkup(alt))
		return
	}
	fmt.Fprintf(b, "#block(above: 0.85em, below: 0.95em, width: 100%%, align(%s, %s))\n\n", typAlign, imgExpr)
}

func (g *generator) writeDrawingBlock(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ctx renderCtx) {
	title := transfer.EffectiveDrawingTitle(blk)
	align, _ := blk.Attrs["align"].(string)
	typAlign := "center"
	switch align {
	case "left", "center", "right":
		typAlign = align
	}

	var relPath string
	if !blk.Unavailable && blk.Drawing != nil {
		key := transfer.DrawingKey(blk.Drawing.DrawingID, blk.Drawing.Version)
		relPath = g.drawingFiles[key]
	}
	if relPath == "" {
		if g.bundle != nil && doc != nil {
			g.bundle.AddWarning(coreapi.ExportWarningImageUnavailable, "drawing block unavailable during PDF export", doc.DocumentID)
		}
		label := strings.TrimSpace(title)
		if label == "" {
			label = g.t("画板不可用", "Drawing unavailable")
		} else {
			label = g.t("画板不可用: ", "Drawing unavailable: ") + label
		}
		fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("画板", "Drawing")), escapeTypstMarkup(label))
		return
	}

	reqW := intAttr(blk.Attrs, "width", 0)
	natW, natH := blk.Drawing.WidthPx, blk.Drawing.HeightPx
	if ctx.inTableCell || ctx.containerDepth > 0 {
		reqWArg := "none"
		reqHArg := "none"
		switch {
		case reqW > 0:
			wPt := min(440, max(24, reqW*3/4))
			if natW > 0 && natH > 0 && wPt*natH/natW > 480 {
				reqHArg = "480pt"
			} else {
				reqWArg = fmt.Sprintf("%dpt", wPt)
			}
		case natW > 0 && natH > 0:
			wPt := min(440, max(48, natW*3/4))
			if wPt*natH/natW > 480 {
				reqHArg = "480pt"
			} else {
				reqWArg = fmt.Sprintf("%dpt", wPt)
			}
		}
		capArg := "none"
		if title != "" {
			capArg = fmt.Sprintf("[%s]", escapeTypstMarkup(title))
		}
		fmt.Fprintf(b, "#df-nested-media(%s, %s, req-w: %s, req-h: %s, caption: %s, keep-together: true)\n\n",
			typAlign, typstString(relPath), reqWArg, reqHArg, capArg)
		return
	}

	var sizeArgs string
	switch {
	case reqW > 0:
		wPt := min(460, max(24, reqW*3/4))
		if natW > 0 && natH > 0 && wPt*natH/natW > 620 {
			sizeArgs = `, height: 620pt, fit: "contain"`
		} else {
			sizeArgs = fmt.Sprintf(", width: %dpt", wPt)
		}
	case natW > 0 && natH > 0:
		wPt := min(460, max(48, natW*3/4))
		if wPt*natH/natW > 620 {
			sizeArgs = `, height: 620pt, fit: "contain"`
		} else {
			sizeArgs = fmt.Sprintf(", width: %dpt", wPt)
		}
	default:
		sizeArgs = `, fit: "contain"`
	}

	imgExpr := fmt.Sprintf("box(width: auto, image(%s%s))", typstString(relPath), sizeArgs)
	if title != "" {
		fmt.Fprintf(b, "#df-figure(%s, %s, [%s])\n\n",
			typAlign, imgExpr, escapeTypstMarkup(title))
		return
	}
	fmt.Fprintf(b, "#block(above: 0.85em, below: 0.95em, width: 100%%, breakable: false, align(%s, %s))\n\n", typAlign, imgExpr)
}

func (g *generator) writeMermaidImage(b *strings.Builder, blk transfer.ResolvedBlock, relPath string, ctx renderCtx) {
	align, _ := blk.Attrs["align"].(string)
	typAlign := "center"
	switch align {
	case "left", "center", "right":
		typAlign = align
	}
	mr := blk.MermaidRender
	if ctx.inTableCell || ctx.containerDepth > 0 {
		reqWArg := "none"
		reqHArg := "none"
		if mr != nil && mr.WidthPx > 0 && mr.HeightPx > 0 {
			wPt := min(440, max(60, mr.WidthPx*3/8))
			hPt := wPt * mr.HeightPx / mr.WidthPx
			if hPt > 480 {
				reqHArg = "480pt"
			} else {
				reqWArg = fmt.Sprintf("%dpt", wPt)
			}
		}
		fmt.Fprintf(b, "#df-nested-media(%s, %s, req-w: %s, req-h: %s, keep-together: true)\n\n",
			typAlign, typstString(relPath), reqWArg, reqHArg)
		return
	}
	// Browser renders Mermaid PNG at 2x DPI (~192px/in), so divide by 2 for CSS px
	// then convert to pt (3/4) capped inside the printable width/height box.
	var sizeArgs string
	if mr != nil && mr.WidthPx > 0 && mr.HeightPx > 0 {
		wPt := min(460, max(60, mr.WidthPx*3/8))
		hPt := wPt * mr.HeightPx / mr.WidthPx
		if hPt > 620 {
			sizeArgs = ", height: 620pt"
		} else {
			sizeArgs = fmt.Sprintf(", width: %dpt", wPt)
		}
	} else {
		sizeArgs = `, fit: "contain"`
	}
	imgExpr := fmt.Sprintf("box(width: auto, image(%s%s))", typstString(relPath), sizeArgs)
	fmt.Fprintf(b, "#block(above: 0.85em, below: 0.95em, width: 100%%, breakable: false, align(%s, %s))\n\n", typAlign, imgExpr)
}

func (g *generator) writeTable(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ctx renderCtx) {
	rows := blk.Content
	if len(rows) == 0 {
		return
	}

	// Calculate grid dimensions with merged cell occupancy so colspan/rowspan never overflow.
	maxCols := 0
	occupied := make(map[[2]int]bool)
	for rIdx, row := range rows {
		cIdx := 0
		for _, cell := range row.Content {
			for occupied[[2]int{rIdx, cIdx}] {
				cIdx++
			}
			colspan := max(1, intAttr(cell.Attrs, "colspan", 1))
			rowspan := max(1, intAttr(cell.Attrs, "rowspan", 1))
			for dr := 0; dr < rowspan; dr++ {
				for dc := 0; dc < colspan; dc++ {
					occupied[[2]int{rIdx + dr, cIdx + dc}] = true
				}
			}
			if cIdx+colspan > maxCols {
				maxCols = cIdx + colspan
			}
			cIdx += colspan
		}
	}
	if maxCols < 1 {
		maxCols = 1
	}

	// KDoc carries column widths on each cell as `colwidth` (one resolved CSS
	// px entry per spanned grid column); there is no table-level width list.
	// Derive one weight per grid column so Typst's `fr` units preserve the
	// authored ratios while scaling the table to the printable width.
	colWeights := make([]int, maxCols)
	occupied = make(map[[2]int]bool)
	for rIdx, row := range rows {
		cIdx := 0
		for _, cell := range row.Content {
			for occupied[[2]int{rIdx, cIdx}] {
				cIdx++
			}
			colspan := max(1, intAttr(cell.Attrs, "colspan", 1))
			rowspan := max(1, intAttr(cell.Attrs, "rowspan", 1))
			if rIdx+rowspan > len(rows) {
				rowspan = max(1, len(rows)-rIdx)
			}
			if cIdx+colspan > maxCols {
				colspan = max(1, maxCols-cIdx)
			}
			for dr := 0; dr < rowspan; dr++ {
				for dc := 0; dc < colspan; dc++ {
					occupied[[2]int{rIdx + dr, cIdx + dc}] = true
				}
			}
			rawWidths, _ := cell.Attrs["colwidth"].([]any)
			for dc := 0; dc < colspan && dc < len(rawWidths); dc++ {
				if w := intFromAny(rawWidths[dc]); w > 0 && cIdx+dc < maxCols && colWeights[cIdx+dc] == 0 {
					colWeights[cIdx+dc] = w
				}
			}
			cIdx += colspan
		}
	}

	// Columns the author never sized fall back to the mean known width; unlike
	// a bare 1fr this keeps every column on one comparable scale.
	knownSum, knownCols := 0, 0
	for _, w := range colWeights {
		if w > 0 {
			knownSum += w
			knownCols++
		}
	}
	allSized := knownCols == maxCols && maxCols > 0
	if knownCols > 0 {
		fallback := max(1, knownSum/knownCols)
		for i, w := range colWeights {
			if w == 0 {
				colWeights[i] = fallback
			}
		}
	}

	totalPx := 0
	colSpec := make([]string, maxCols)
	for i, w := range colWeights {
		if w > 0 {
			totalPx += w
			colSpec[i] = fmt.Sprintf("%dfr", w)
			continue
		}
		colSpec[i] = "1fr"
	}

	borderStyle := strAttr(blk.Attrs, "borderStyle", "solid")
	borderWidthPt := float64(max(1, intAttr(blk.Attrs, "borderWidth", 1))) * 0.6
	borderColorHex := blendHexOnWhite(strAttr(blk.Attrs, "borderColor", "#CBD5E1"), intAttr(blk.Attrs, "borderOpacity", 100))
	tblStroke := "none"
	if borderStyle != "none" {
		tblStroke = fmt.Sprintf("%.2fpt + rgb(\"#%s\")", borderWidthPt, borderColorHex)
	}

	// Leading rows composed of tableHeader cells become repeatable table.header(repeat: true, ...).
	headerRowCount := 0
	for _, row := range rows {
		if rowHasHeader(row) {
			headerRowCount++
		} else {
			break
		}
	}

	useSizedWrapper := allSized && totalPx > 0
	if useSizedWrapper {
		fmt.Fprintf(b, "#df-sized-table(%.2fpt, table(\n  columns: (%s),\n  inset: 6pt,\n  stroke: %s,\n  align: left + top,\n",
			float64(totalPx)*0.75, strings.Join(colSpec, ", "), tblStroke)
	} else {
		fmt.Fprintf(b, "#table(\n  columns: (%s),\n  inset: 6pt,\n  stroke: %s,\n  align: left + top,\n",
			strings.Join(colSpec, ", "), tblStroke)
	}

	occupied = make(map[[2]int]bool)
	emitRow := func(rIdx int, row transfer.ResolvedBlock, indent string) {
		cIdx := 0
		for _, cell := range row.Content {
			for occupied[[2]int{rIdx, cIdx}] {
				cIdx++
			}
			colspan := max(1, intAttr(cell.Attrs, "colspan", 1))
			rowspan := max(1, intAttr(cell.Attrs, "rowspan", 1))
			if rIdx+rowspan > len(rows) {
				rowspan = max(1, len(rows)-rIdx)
			}
			if cIdx+colspan > maxCols {
				colspan = max(1, maxCols-cIdx)
			}
			for dr := 0; dr < rowspan; dr++ {
				for dc := 0; dc < colspan; dc++ {
					occupied[[2]int{rIdx + dr, cIdx + dc}] = true
				}
			}

			var args []string
			if colspan > 1 {
				args = append(args, fmt.Sprintf("colspan: %d", colspan))
			}
			if rowspan > 1 {
				args = append(args, fmt.Sprintf("rowspan: %d", rowspan))
			}
			if bg, ok := cell.Attrs["backgroundColor"].(string); ok && bg != "" {
				fillHex := blendHexOnWhite(bg, intAttr(cell.Attrs, "backgroundOpacity", 100))
				args = append(args, fmt.Sprintf("fill: rgb(\"#%s\")", fillHex))
			} else if cell.Type == "tableHeader" {
				args = append(args, "fill: rgb(\"#F1F5F9\")")
			}

			var cellBody strings.Builder
			g.writeBlocks(&cellBody, doc, cell.Content, ctx.enterTableCell())
			bodyStr := strings.TrimSpace(cellBody.String())
			if cell.Type == "tableHeader" && bodyStr != "" {
				bodyStr = fmt.Sprintf("#set text(weight: \"bold\"); %s", bodyStr)
			}
			if len(args) > 0 {
				fmt.Fprintf(b, "%s  table.cell(%s)[%s],\n", indent, strings.Join(args, ", "), bodyStr)
			} else {
				fmt.Fprintf(b, "%s  [%s],\n", indent, bodyStr)
			}
			cIdx += colspan
		}
		// Pad trailing uncovered cells in non-header rows if a row had fewer cells.
		for cIdx < maxCols {
			if !occupied[[2]int{rIdx, cIdx}] {
				fmt.Fprintf(b, "%s  [],\n", indent)
			}
			cIdx++
		}
	}

	if headerRowCount > 0 {
		b.WriteString("  table.header(\n    repeat: true,\n")
		for rIdx := 0; rIdx < headerRowCount; rIdx++ {
			emitRow(rIdx, rows[rIdx], "  ")
		}
		b.WriteString("  ),\n")
	}
	for rIdx := headerRowCount; rIdx < len(rows); rIdx++ {
		emitRow(rIdx, rows[rIdx], "")
	}
	if useSizedWrapper {
		b.WriteString("))\n\n")
	} else {
		b.WriteString(")\n\n")
	}
}

func rowHasHeader(row transfer.ResolvedBlock) bool {
	if len(row.Content) == 0 {
		return false
	}
	for _, cell := range row.Content {
		if cell.Type == "tableHeader" {
			return true
		}
	}
	return false
}

func (g *generator) renderInlines(doc *transfer.ExportNode, inlines []transfer.ResolvedInline) string {
	if len(inlines) == 0 {
		return ""
	}
	var b strings.Builder
	for _, inl := range inlines {
		switch inl.Type {
		case "hardBreak":
			b.WriteString("\\ \n")
		case "mention":
			name := inl.DisplayName
			if name == "" {
				name = inl.UserID
			}
			fmt.Fprintf(&b, "#text(weight: \"semibold\", fill: rgb(\"#1D4ED8\"))[\\@%s];", escapeTypstMarkup(name))
		case "inlineMath":
			if ok, _ := isSupportedMitexLatex(inl.Latex); ok {
				g.usesMitex = true
				fmt.Fprintf(&b, "#mi(%s);", typstString(strings.TrimSpace(inl.Latex)))
			} else {
				if g.bundle != nil {
					g.bundle.AddWarning(coreapi.ExportWarningMathDegraded, "complex inlineMath degraded to monospace text in PDF", doc.DocumentID)
				}
				fmt.Fprintf(&b, "#raw(%s, block: false);", typstString(strings.TrimSpace(inl.Latex)))
			}
		case "text":
			if inl.Text == "" {
				continue
			}
			b.WriteString(g.renderTextRun(doc, inl.Text, inl.Marks))
		}
	}
	return b.String()
}

func (g *generator) renderTextRun(doc *transfer.ExportNode, text string, marks []transfer.ResolvedMark) string {
	hasCode := false
	for _, m := range marks {
		if m.Type == "code" {
			hasCode = true
			break
		}
	}

	var out string
	if hasCode {
		out = fmt.Sprintf("#raw(%s, block: false)", typstString(text))
	} else {
		out = escapeTypstMarkup(text)
	}

	for _, m := range marks {
		switch m.Type {
		case "code":
			// Handled at inner layer via #raw(..., block: false).
		case "bold", "strong":
			out = fmt.Sprintf("#strong[%s]", out)
		case "italic", "em":
			out = fmt.Sprintf("#emph[%s]", out)
		case "underline":
			out = fmt.Sprintf("#underline[%s]", out)
		case "strike":
			out = fmt.Sprintf("#strike[%s]", out)
		case "highlight":
			fill := "#FEF08A"
			if c, ok := m.Attrs["color"].(string); ok && isSafeHexColor(c) {
				fill = normalizeHexColor(c)
			}
			out = fmt.Sprintf("#highlight(fill: rgb(%s))[%s]", typstString(fill), out)
		case "textStyle":
			var styleArgs []string
			if c, ok := m.Attrs["color"].(string); ok && isSafeHexColor(c) {
				styleArgs = append(styleArgs, "fill: rgb("+typstString(normalizeHexColor(c))+")")
			}
			if sz := intAttr(m.Attrs, "fontSize", 0); sz >= 8 && sz <= 72 {
				pt := float64(sz) * g.bodySizePt() / editorDefaultFontSizePx
				styleArgs = append(styleArgs, fmt.Sprintf("size: %.2fpt", pt))
			}
			if len(styleArgs) > 0 {
				out = fmt.Sprintf("#text(%s)[%s]", strings.Join(styleArgs, ", "), out)
			}
		case "link":
			href, _ := m.Attrs["href"].(string)
			if targetID, ok := parseInternalAnchorHref(href); ok {
				if lbl := g.resolveLocalBlockLabel(doc, targetID); lbl != "" {
					out = fmt.Sprintf("#link(<%s>)[%s]", lbl, out)
				}
			} else if isSafeExternalHref(href) {
				out = fmt.Sprintf("#link(%s)[%s]", typstString(href), out)
			}
		case "documentLink":
			if doc != nil {
				if target, ok := doc.LookupLinkTarget(m.Attrs); ok && target.InScope && target.TargetNode != nil {
					lbl := g.resolveLinkLabel(target)
					if lbl != "" {
						out = fmt.Sprintf("#link(<%s>)[%s]", lbl, out)
					}
				}
			}
		}
	}
	if strings.HasPrefix(out, "#") {
		out += ";"
	}
	return out
}

func (g *generator) bodySizePt() float64 {
	if g.ro.template == string(coreapi.CompactPrint) {
		return 9.5
	}
	return 10.5
}

func parseInternalAnchorHref(href string) (string, bool) {
	trimmed := strings.TrimSpace(href)
	if !strings.HasPrefix(trimmed, "#") {
		return "", false
	}
	target := strings.TrimSpace(strings.TrimPrefix(trimmed, "#"))
	if target == "" {
		return "", false
	}
	return target, true
}

func (g *generator) resolveLocalBlockLabel(doc *transfer.ExportNode, targetID string) string {
	if doc == nil || targetID == "" {
		return ""
	}
	blockSet := g.directBlock[doc.DocumentID]
	if len(blockSet) == 0 {
		return ""
	}
	resolvedID := targetID
	if !blockSet[resolvedID] {
		if decoded, err := url.PathUnescape(targetID); err == nil && decoded != "" && blockSet[decoded] {
			resolvedID = decoded
		} else {
			return ""
		}
	}
	return blockLabel(doc.DocumentID, resolvedID)
}

func (g *generator) resolveLinkLabel(target transfer.LinkTarget) string {
	if target.TargetNode == nil {
		return ""
	}
	docID := target.TargetNode.DocumentID
	if target.BlockID != "" {
		if g.directBlock[docID][target.BlockID] {
			return blockLabel(docID, target.BlockID)
		}
	}
	return docLabel(docID)
}

func collectDirectBlockIDs(blocks []transfer.ResolvedBlock, set map[string]bool) {
	for _, blk := range blocks {
		if blk.ID != "" && isLabelledBlockType(blk.Type) && !set[blk.ID] {
			set[blk.ID] = true
		}
		// Do not recurse into snippetRef/documentRef expanded payloads because
		// labels are only emitted for a document's own direct/container blocks.
		if blk.Type == "snippetRef" || blk.Type == "documentRef" {
			continue
		}
		if len(blk.Content) > 0 {
			collectDirectBlockIDs(blk.Content, set)
		}
	}
}

func isLabelledBlockType(blockType string) bool {
	switch blockType {
	case "heading",
		"paragraph",
		"blockquote",
		"codeBlock",
		"divider",
		"bulletList",
		"orderedList",
		"taskList",
		"image",
		"attachment",
		"table",
		"callout",
		"steps",
		"tabs",
		"details",
		"snippetRef",
		"documentRef",
		"apiRef",
		"embed",
		"mathBlock",
		"mermaidBlock",
		"drawingBlock":
		return true
	default:
		return false
	}
}

func docLabel(docID string) string {
	return "doc-" + sanitizeLabelPart(docID)
}

func folderLabel(nodeID string) string {
	return "sec-" + sanitizeLabelPart(nodeID)
}

func blockLabel(docID, blockID string) string {
	return "blk-" + sanitizeLabelPart(docID) + "-" + sanitizeLabelPart(blockID)
}

func sanitizeLabelPart(s string) string {
	if s == "" {
		return "x"
	}
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "x"
	}
	if strings.HasPrefix(out, "#") {
		out += ";"
	}
	return out
}

// escapeTypstMarkup escapes every Typst markup metacharacter so arbitrary user
// text (including `#import`, `$...$`, `<label>`, `@ref`, `//`, `/*`, `[...]`)
// renders literally and cannot inject Typst directives or code.
func escapeTypstMarkup(s string) string {
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	var b strings.Builder
	b.Grow(len(s) + 8)
	for _, r := range s {
		switch r {
		case '\\', '#', '$', '@', '<', '>', '[', ']', '*', '_', '`', '~', '=', '-', '+', '/':
			b.WriteByte('\\')
			b.WriteRune(r)
		case '\n':
			b.WriteString("\\ \n")
		default:
			if r < 0x20 && r != '\t' {
				continue
			}
			b.WriteRune(r)
		}
	}
	return b.String()
}

// typstString encodes s as a double-quoted Typst string literal with strict
// escaping of backslashes, quotes, newlines, and control characters.
func typstString(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	var b strings.Builder
	b.Grow(len(s) + 4)
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '\n':
			b.WriteString(`\n`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				continue
			}
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

func sanitizeLang(lang string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(lang) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '+' || r == '#' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isSafeExternalHref(href string) bool {
	trimmed := strings.TrimSpace(strings.ToLower(href))
	return strings.HasPrefix(trimmed, "https://") ||
		strings.HasPrefix(trimmed, "http://") ||
		strings.HasPrefix(trimmed, "mailto:")
}

func isSafeHexColor(raw string) bool {
	c := strings.TrimPrefix(strings.TrimSpace(raw), "#")
	if len(c) != 3 && len(c) != 6 {
		return false
	}
	for _, r := range c {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')) {
			return false
		}
	}
	return true
}

func normalizeHexColor(raw string) string {
	c := strings.TrimPrefix(strings.TrimSpace(raw), "#")
	if len(c) == 3 {
		c = string([]byte{c[0], c[0], c[1], c[1], c[2], c[2]})
	}
	return "#" + strings.ToUpper(c)
}

func blendHexOnWhite(rawHex string, opacityPct int) string {
	c := strings.TrimPrefix(strings.TrimSpace(rawHex), "#")
	if len(c) == 3 {
		c = string([]byte{c[0], c[0], c[1], c[1], c[2], c[2]})
	}
	if len(c) != 6 {
		return "CBD5E1"
	}
	v, err := strconv.ParseUint(c, 16, 32)
	if err != nil {
		return "CBD5E1"
	}
	if opacityPct >= 100 {
		return strings.ToUpper(c)
	}
	if opacityPct < 0 {
		opacityPct = 0
	}
	r := int((v >> 16) & 0xff)
	gr := int((v >> 8) & 0xff)
	bl := int(v & 0xff)
	blend := func(ch int) int {
		return (ch*opacityPct + 255*(100-opacityPct) + 50) / 100
	}
	return fmt.Sprintf("%02X%02X%02X", blend(r), blend(gr), blend(bl))
}

func startsWithH1(blocks []transfer.ResolvedBlock) bool {
	if len(blocks) == 0 || blocks[0].Type != "heading" {
		return false
	}
	return intAttr(blocks[0].Attrs, "level", 2) == 1
}

func intAttr(attrs map[string]any, key string, def int) int {
	if attrs == nil {
		return def
	}
	v, ok := attrs[key]
	if !ok {
		return def
	}
	parsed := intFromAny(v)
	if parsed == 0 {
		switch x := v.(type) {
		case float64:
			if x == 0 {
				return 0
			}
		case int:
			if x == 0 {
				return 0
			}
		default:
			return def
		}
	}
	return parsed
}

func intFromAny(v any) int {
	switch x := v.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(x))
		return n
	default:
		return 0
	}
}

func strAttr(attrs map[string]any, key, def string) string {
	if attrs == nil {
		return def
	}
	if s, ok := attrs[key].(string); ok && strings.TrimSpace(s) != "" {
		return strings.TrimSpace(s)
	}
	return def
}

func clamp(v, minV, maxV int) int {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}

func formatByteSize(n int64) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	if n < 1024*1024 {
		return fmt.Sprintf("%.1f KB", float64(n)/1024)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/(1024*1024))
}

func wrapCodeLines(code string, maxRunes int) string {
	if maxRunes <= 0 || code == "" {
		return code
	}
	srcLines := strings.Split(strings.ReplaceAll(code, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(srcLines))
	for _, line := range srcLines {
		runes := []rune(line)
		if len(runes) <= maxRunes {
			out = append(out, line)
			continue
		}
		for len(runes) > maxRunes {
			cut := maxRunes
			for i := maxRunes - 1; i > maxRunes/2; i-- {
				if runes[i] == ' ' || runes[i] == '\t' || runes[i] == '/' || runes[i] == ',' || runes[i] == ';' {
					cut = i + 1
					break
				}
			}
			out = append(out, string(runes[:cut]))
			runes = runes[cut:]
		}
		if len(runes) > 0 {
			out = append(out, string(runes))
		}
	}
	return strings.Join(out, "\n")
}
