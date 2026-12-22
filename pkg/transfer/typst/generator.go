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
	"encoding/binary"
	"fmt"
	"image/gif"
	"image/jpeg"
	"image/png"
	"mime"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"golang.org/x/image/webp"
)

// editorDefaultFontSizePx is the editor's 1rem body baseline (.kdoc-body).
const editorDefaultFontSizePx = 16.0

var hexColorRe = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

//go:embed template.typ
var embeddedTemplate string

// Options controls Typst PDF rendering, mapping directly to
// transfer.PDFOptions plus resolved presentation metadata.
type Options struct {
	// SingleDocument adjusts defaults when exporting one document rather than
	// a multi-document Space/subtree book (includeCover/includeToc/numberSections/
	// pageBreakPerDocument default to false for single-doc, true for Space books).
	SingleDocument bool
	// PdfOptions holds the domain PDF presentation overrides.
	PdfOptions *transfer.PDFOptions
	// CoverLogoAsset is the pre-resolved, permission-checked brand logo asset
	// when PdfOptions.CoverLogoAssetID is set.
	CoverLogoAsset *transfer.ExportAsset
	// CoverImageAsset is the pre-resolved, permission-checked cover hero image
	// asset when PdfOptions.CoverImageAssetID is set.
	CoverImageAsset *transfer.ExportAsset
	// CoverDate overrides the cover footer date string (defaults to UTC YYYY-MM-DD).
	CoverDate string
	// StrictMode disables bounded fallback degradation in ExportPDF/CompileWithFallback
	// so any deterministic compilation failure fails immediately (internal testing/CI only).
	StrictMode bool
	// OnProgress reports completed/total document generation progress when set.
	OnProgress func(current, total int)
}

// SourceFile represents one local file written into the Typst sandbox root.
type SourceFile struct {
	// RelPath is a clean POSIX path relative to the sandbox root (e.g. "template.typ", "assets/img.png").
	RelPath string
	Data    []byte
}

// BlockLineRange records the 1-based inclusive line span and risk attributes of
// one top-level block inside a generated per-document Typst file.
type BlockLineRange struct {
	BlockIdx       int
	BlockID        string
	BlockType      string
	StartLine      int
	EndLine        int
	DeclaredLabels []string
	UsesMitex      bool
	HasMath        bool
	HasMedia       bool
	HasTable       bool
	IsContainer    bool
}

// DocFile represents one per-document Typst body file generated under `docs/`.
type DocFile struct {
	Index          int
	DocumentID     string
	Title          string
	RelPath        string
	Source         string
	UsesMitex      bool
	HeadingOffset  int
	DeclaredLabels []string
	BlockRanges    []BlockLineRange
	BlockSources   []string
	PreparedBlocks []transfer.ResolvedBlock
	Node           *transfer.ExportNode
}

// SourcePackage is the complete, self-contained Typst input bundle ready for
// sandboxed `typst compile` execution.
type SourcePackage struct {
	MainTypst string
	Files     []SourceFile
	DocFiles  []DocFile
	UsesMitex bool
	Warnings  []transfer.ExportWarning

	ro               resolvedOptions
	allLabels        []string
	referencedLabels map[string]bool
	singleDocument   bool
	attachmentLines  string
	skeletonBody     string
}

// CombinedTypst returns MainTypst followed by all per-document Typst files in
// document order, supporting assertions across the full generated Typst source.
func (p *SourcePackage) CombinedTypst() string {
	if p == nil {
		return ""
	}
	if len(p.DocFiles) == 0 {
		return p.MainTypst
	}
	var b strings.Builder
	b.WriteString(p.MainTypst)
	for _, df := range p.DocFiles {
		b.WriteByte('\n')
		b.WriteString(df.Source)
	}
	return b.String()
}

// DocFileByID looks up a generated per-document source file by DocumentID.
func (p *SourcePackage) DocFileByID(docID string) (DocFile, bool) {
	if p == nil {
		return DocFile{}, false
	}
	for _, df := range p.DocFiles {
		if df.DocumentID == docID {
			return df, true
		}
	}
	return DocFile{}, false
}

// FileData returns the bytes of a staged sandbox file (or main.typ) by path.
func (p *SourcePackage) FileData(relPath string) ([]byte, bool) {
	if p == nil {
		return nil, false
	}
	clean := path.Clean(strings.TrimPrefix(relPath, "/"))
	if clean == "main.typ" {
		return []byte(p.MainTypst), true
	}
	for _, f := range p.Files {
		if path.Clean(strings.TrimPrefix(f.RelPath, "/")) == clean {
			return f.Data, true
		}
	}
	return nil, false
}

type stagedAttachmentEntry struct {
	relPath   string
	filename  string
	mediaType string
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
		bundle:           bundle,
		opts:             opts,
		ro:               ro,
		usedLabels:       make(map[string]bool),
		referencedLabels: make(map[string]bool),
		assetFiles:       make(map[string]string),
		attachmentFiles:  make(map[string]string),
		attachedPaths:    make(map[string]bool),
		embeddedDocs:     make(map[string]bool),
		unembeddedDocs:   make(map[string]bool),
		drawingFiles:     make(map[string]string),
		mermaidFiles:     make(map[string]string),
		directBlock:      make(map[string]map[string]bool),
		preparedBlocks:   make(map[string][]transfer.ResolvedBlock, len(bundle.OrderedDocs)),
		sandboxPaths:     map[string]bool{"template.typ": true},
		headingTracker:   transfer.NewHeadingTracker(),
	}

	// Normalize over-deep or illegally nested containers in memory only (never
	// mutating bundle/database bodies), then pre-index direct block IDs so
	// documentLink targets align 1:1 with emitted <blk-...> anchors.
	totalDocs := len(bundle.OrderedDocs)
	for idx, doc := range bundle.OrderedDocs {
		prepared := normalizeResolvedBlocksForExport(doc.ResolvedBlocks)
		g.preparedBlocks[doc.DocumentID] = prepared
		set := make(map[string]bool)
		collectDirectBlockIDs(prepared, set)
		g.directBlock[doc.DocumentID] = set
		if opts.OnProgress != nil {
			opts.OnProgress(idx+1, totalDocs)
		}
	}

	// Stage sandbox files: template.typ + validated media/diagrams + optional cover assets.
	g.files = []SourceFile{
		{RelPath: "template.typ", Data: []byte(embeddedTemplate)},
	}
	for _, assetID := range bundle.AssetOrder {
		asset := bundle.Assets[assetID]
		if asset == nil {
			continue
		}
		rawData := asset.Data
		if len(rawData) == 0 && asset.OpenStream != nil {
			if loaded, loadErr := asset.LoadBytes(context.Background()); loadErr == nil {
				rawData = loaded
			}
		}
		if len(rawData) == 0 {
			continue
		}
		rel, data, ok := prepareSandboxAsset(asset.ZipPath, asset.MediaType, rawData)
		if !ok {
			continue
		}
		rel = g.dedupSandboxPath(rel)
		g.assetFiles[assetID] = rel
		g.files = append(g.files, SourceFile{RelPath: rel, Data: data})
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
		candidateRel := path.Join("assets", "mermaid-"+short+".png")
		rel, data, ok := prepareSandboxAsset(candidateRel, mr.MediaType, mr.Data)
		if !ok {
			continue
		}
		rel = g.dedupSandboxPath(rel)
		g.mermaidFiles[sha] = rel
		g.files = append(g.files, SourceFile{RelPath: rel, Data: data})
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
			if cleanRel, data, ok := prepareSandboxAsset(svgPath, "image/svg+xml", dr.SvgData); ok {
				cleanRel = g.dedupSandboxPath(cleanRel)
				g.drawingFiles[drKey] = cleanRel
				g.files = append(g.files, SourceFile{RelPath: cleanRel, Data: data})
				continue
			}
		}
		if len(dr.PngData) > 0 {
			pngPath := strings.TrimSuffix(svgPath, ".svg") + ".png"
			if pngPath == svgPath {
				pngPath = svgPath + ".png"
			}
			if cleanRel, data, ok := prepareSandboxAsset(pngPath, "image/png", dr.PngData); ok {
				cleanRel = g.dedupSandboxPath(cleanRel)
				g.drawingFiles[drKey] = cleanRel
				g.files = append(g.files, SourceFile{RelPath: cleanRel, Data: data})
			}
		}
	}
	stageCoverAsset := func(asset *transfer.ExportAsset, namePrefix, kindLabel string) string {
		if asset == nil {
			return ""
		}
		if existing, ok := g.assetFiles[asset.AssetID]; ok && existing != "" {
			return existing
		}
		rawData := asset.Data
		if len(rawData) == 0 && asset.OpenStream != nil {
			if loaded, loadErr := asset.LoadBytes(context.Background()); loadErr == nil {
				rawData = loaded
			}
		}
		if len(rawData) == 0 {
			g.bundle.AddWarning(transfer.ExportWarningImageUnavailable, fmt.Sprintf("%s asset invalid or unsupported during PDF export", kindLabel), "")
			return ""
		}
		ext := extForAsset(asset.Filename, asset.MediaType)
		rel := path.Join("assets", namePrefix+ext)
		cleanRel, data, ok := prepareSandboxAsset(rel, asset.MediaType, rawData)
		if !ok {
			g.bundle.AddWarning(transfer.ExportWarningImageUnavailable, fmt.Sprintf("%s asset invalid or unsupported during PDF export", kindLabel), "")
			return ""
		}
		cleanRel = g.dedupSandboxPath(cleanRel)
		g.files = append(g.files, SourceFile{RelPath: cleanRel, Data: data})
		return cleanRel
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
							rel := g.dedupSandboxPath(path.Join("attachments", uniqueName))
							g.attachmentFiles[key] = rel
							g.files = append(g.files, SourceFile{RelPath: rel, Data: data})
							g.embeddedDocs[docID] = true
							if !g.attachedPaths[rel] {
								g.attachedPaths[rel] = true
								g.stagedAttachments = append(g.stagedAttachments, stagedAttachmentEntry{
									relPath:   rel,
									filename:  blk.Asset.Filename,
									mediaType: blk.Asset.MediaType,
								})
							}
						} else {
							g.attachmentFiles[key] = ""
							g.unembeddedDocs[docID] = true
						}
					} else if rel := g.attachmentFiles[key]; rel != "" {
						g.embeddedDocs[docID] = true
						if !g.attachedPaths[rel] {
							g.attachedPaths[rel] = true
							g.stagedAttachments = append(g.stagedAttachments, stagedAttachmentEntry{
								relPath:   rel,
								filename:  blk.Asset.Filename,
								mediaType: blk.Asset.MediaType,
							})
						}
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
		stageAttachments(doc.DocumentID, g.docBlocks(doc))
	}
	ro.coverLogoPath = stageCoverAsset(opts.CoverLogoAsset, "cover-logo", "cover logo")
	ro.coverImagePath = stageCoverAsset(opts.CoverImageAsset, "cover-image", "cover image")
	g.ro = ro

	var bodyBuf strings.Builder
	if opts.SingleDocument && len(bundle.OrderedDocs) == 1 {
		g.writeSingleDocument(&bodyBuf, bundle.OrderedDocs[0])
	} else {
		g.writeTreeNodes(&bodyBuf, bundle.Nodes, 1)
	}

	attachmentLines := buildAttachmentLines(g.stagedAttachments)
	skeletonBody := bodyBuf.String()
	mainSrc := buildMainTypst(ro, attachmentLines, skeletonBody)

	pkgWarnings := make([]transfer.ExportWarning, 0, len(bundle.Warnings))
	for _, w := range bundle.Warnings {
		if w.Code == transfer.ExportWarningAttachmentMetadataOnly && len(w.DocumentIDs) > 0 {
			remaining := make([]string, 0, len(w.DocumentIDs))
			for _, docID := range w.DocumentIDs {
				if !g.embeddedDocs[docID] || g.unembeddedDocs[docID] {
					remaining = append(remaining, docID)
				}
			}
			if len(remaining) == 0 {
				continue
			}
			copied := w
			copied.DocumentIDs = remaining
			pkgWarnings = append(pkgWarnings, copied)
			continue
		}
		pkgWarnings = append(pkgWarnings, w)
	}

	return &SourcePackage{
		MainTypst:        mainSrc,
		Files:            g.files,
		DocFiles:         g.docFiles,
		UsesMitex:        g.usesMitex,
		Warnings:         pkgWarnings,
		ro:               ro,
		allLabels:        g.allLabels,
		referencedLabels: g.referencedLabels,
		singleDocument:   opts.SingleDocument,
		attachmentLines:  attachmentLines,
		skeletonBody:     skeletonBody,
	}, nil
}

func resolvePDFOptions(bundle *transfer.ExportBundle, opts Options) resolvedOptions {
	isSingle := opts.SingleDocument
	ro := resolvedOptions{
		template:        string(transfer.PDFTemplateTechnicalHandbook),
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
	if p.PaperSize != nil && *p.PaperSize == transfer.PDFPaperSizeLetter {
		ro.paper = "us-letter"
	}
	if p.IncludeCover != nil {
		ro.includeCover = *p.IncludeCover
	}
	if t, ok := p.CoverTitle.Get(); ok {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			ro.coverTitle = trimmed
		}
	}
	if p.CoverSubtitle.IsSpecified() {
		if sub, ok := p.CoverSubtitle.Get(); ok {
			ro.coverSubtitle = strings.TrimSpace(sub)
		} else {
			ro.coverSubtitle = ""
		}
	}
	if footer, ok := p.CoverFooterText.Get(); ok {
		ro.coverFooter = strings.TrimSpace(footer)
	}
	if p.IncludeTOC != nil {
		ro.includeToc = *p.IncludeTOC
	}
	if p.TOCDepth != nil && *p.TOCDepth >= 1 && *p.TOCDepth <= 4 {
		ro.tocDepth = *p.TOCDepth
	}
	if p.NumberSections != nil {
		ro.numberSections = *p.NumberSections
	}
	if p.PageBreakPerDocument != nil {
		ro.pageBreakPerDoc = *p.PageBreakPerDocument
	}
	if h, ok := p.HeaderText.Get(); ok {
		ro.headerText = strings.TrimSpace(h)
	}
	if f, ok := p.FooterText.Get(); ok {
		ro.footerText = strings.TrimSpace(f)
	}
	if accent, ok := p.AccentColor.Get(); ok {
		if c := strings.TrimSpace(accent); hexColorRe.MatchString(c) {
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

func prepareSandboxAsset(relPath, _ string, data []byte) (string, []byte, bool) {
	if len(data) == 0 {
		return "", nil, false
	}
	clean := path.Clean(strings.TrimPrefix(relPath, "/"))
	if clean == "." || strings.HasPrefix(clean, "..") {
		clean = "assets/asset.bin"
	}

	if hasUnsupportedImageMagic(data) {
		return "", nil, false
	}

	switch {
	case bytes.HasPrefix(data, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		if !isStructurallyCompletePNG(data) {
			return "", nil, false
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
			return "", nil, false
		}
		return replaceExt(clean, ".png"), data, true

	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || !jpegHasScanData(data) {
			return "", nil, false
		}
		ext := ".jpg"
		if strings.EqualFold(path.Ext(clean), ".jpeg") {
			ext = ".jpeg"
		}
		return replaceExt(clean, ext), data, true

	case bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a")):
		cfg, err := gif.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
			return "", nil, false
		}
		return replaceExt(clean, ".gif"), data, true

	case len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		// Transcode WebP to PNG so Typst renders it reliably; never pass corrupt WebP bytes through.
		img, err := webp.Decode(bytes.NewReader(data))
		if err != nil || img == nil || img.Bounds().Dx() <= 0 || img.Bounds().Dy() <= 0 {
			return "", nil, false
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil || buf.Len() == 0 {
			return "", nil, false
		}
		return replaceExt(clean, ".png"), buf.Bytes(), true

	case looksLikeSVGData(data):
		if !transfer.IsWellFormedSVG(data) {
			return "", nil, false
		}
		return replaceExt(clean, ".svg"), data, true

	default:
		return "", nil, false
	}
}

func hasUnsupportedImageMagic(data []byte) bool {
	if len(data) >= 2 && data[0] == 'B' && data[1] == 'M' {
		return true // BMP
	}
	if len(data) >= 4 && data[0] == 0 && data[1] == 0 && (data[2] == 1 || data[2] == 2) && data[3] == 0 {
		return true // ICO / CUR
	}
	if len(data) >= 4 && ((data[0] == 'I' && data[1] == 'I' && data[2] == 42 && data[3] == 0) ||
		(data[0] == 'M' && data[1] == 'M' && data[2] == 0 && data[3] == 42)) {
		return true // TIFF
	}
	if len(data) >= 12 && string(data[4:8]) == "ftyp" {
		return true // ISO BMFF (AVIF / HEIC / HEIF)
	}
	return false
}

func isStructurallyCompletePNG(data []byte) bool {
	if len(data) < 8 {
		return false
	}
	pos := 8
	seenIHDR := false
	seenIDAT := false
	for pos+12 <= len(data) {
		chunkLen := int(binary.BigEndian.Uint32(data[pos : pos+4]))
		if chunkLen < 0 || pos+12+chunkLen > len(data) {
			return false
		}
		chunkType := string(data[pos+4 : pos+8])
		switch chunkType {
		case "IHDR":
			if seenIHDR || chunkLen != 13 {
				return false
			}
			seenIHDR = true
		case "IDAT":
			if !seenIHDR {
				return false
			}
			if chunkLen > 0 {
				seenIDAT = true
			}
		case "IEND":
			return seenIHDR && seenIDAT && chunkLen == 0
		}
		pos += 12 + chunkLen
	}
	return false
}

func jpegHasScanData(data []byte) bool {
	pos := 2
	for pos+1 < len(data) {
		if data[pos] != 0xFF {
			return false
		}
		for pos < len(data) && data[pos] == 0xFF {
			pos++
		}
		if pos >= len(data) {
			return false
		}
		marker := data[pos]
		pos++
		if marker == 0x00 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x01 || marker == 0xD8 {
			continue
		}
		if marker == 0xD9 {
			return false
		}
		if pos+2 > len(data) {
			return false
		}
		segLen := int(binary.BigEndian.Uint16(data[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(data) {
			return false
		}
		if marker == 0xDA {
			return pos+segLen < len(data)
		}
		pos += segLen
	}
	return false
}

func looksLikeSVGData(data []byte) bool {
	trimmed := bytes.TrimSpace(data)
	trimmed = bytes.TrimPrefix(trimmed, []byte{0xEF, 0xBB, 0xBF})
	trimmed = bytes.TrimSpace(trimmed)
	return bytes.HasPrefix(trimmed, []byte("<"))
}

func replaceExt(cleanPath, targetExt string) string {
	cur := path.Ext(cleanPath)
	if cur == "" {
		return cleanPath + targetExt
	}
	return strings.TrimSuffix(cleanPath, cur) + targetExt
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
	allLabels          []string
	referencedLabels   map[string]bool
	activeBlockLabels  *[]string
	activeBlockMitex   bool
	assetFiles         map[string]string
	attachmentFiles    map[string]string
	attachedPaths      map[string]bool
	stagedAttachments  []stagedAttachmentEntry
	embeddedDocs       map[string]bool
	unembeddedDocs     map[string]bool
	drawingFiles       map[string]string
	mermaidFiles       map[string]string
	directBlock        map[string]map[string]bool
	preparedBlocks     map[string][]transfer.ResolvedBlock
	sandboxPaths       map[string]bool
	files              []SourceFile
	docFiles           []DocFile
	headingTracker     *transfer.HeadingTracker
}

func (g *generator) docBlocks(doc *transfer.ExportNode) []transfer.ResolvedBlock {
	if doc == nil {
		return nil
	}
	if blocks, ok := g.preparedBlocks[doc.DocumentID]; ok {
		return blocks
	}
	return doc.ResolvedBlocks
}

func (g *generator) dedupSandboxPath(rel string) string {
	clean := path.Clean(strings.TrimPrefix(rel, "/"))
	if clean == "." || strings.HasPrefix(clean, "..") {
		clean = "assets/asset.bin"
	}
	if !g.sandboxPaths[clean] {
		g.sandboxPaths[clean] = true
		return clean
	}
	ext := path.Ext(clean)
	stem := strings.TrimSuffix(clean, ext)
	for i := 2; ; i++ {
		candidate := fmt.Sprintf("%s-%d%s", stem, i, ext)
		if !g.sandboxPaths[candidate] {
			g.sandboxPaths[candidate] = true
			return candidate
		}
	}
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
	g.allLabels = append(g.allLabels, candidate)
	if g.activeBlockLabels != nil {
		*g.activeBlockLabels = append(*g.activeBlockLabels, candidate)
	}
	return candidate, true
}

func (g *generator) recordReferencedLabel(lbl string) {
	if lbl != "" && g.referencedLabels != nil {
		g.referencedLabels[lbl] = true
	}
}

func (g *generator) t(zh, en string) string {
	return localizedText(g.ro.locale, zh, en)
}

func localizedText(locale, zh, en string) string {
	if locale == "zh" {
		return zh
	}
	return en
}

func rootAbsPath(rel string) string {
	clean := path.Clean(strings.TrimPrefix(rel, "/"))
	if clean == "" || clean == "." || strings.HasPrefix(clean, "..") {
		return ""
	}
	return "/" + clean
}

func sanitizeDocFilenamePart(docID string) string {
	part := sanitizeLabelPart(docID)
	if len(part) > 48 {
		part = strings.TrimRight(part[:48], "-_")
		if part == "" {
			part = "doc"
		}
	}
	return part
}

func buildAttachmentLines(entries []stagedAttachmentEntry) string {
	if len(entries) == 0 {
		return ""
	}
	var b strings.Builder
	for _, entry := range entries {
		absPath := rootAbsPath(entry.relPath)
		if absPath == "" {
			continue
		}
		args := []string{typstString(absPath)}
		if desc := strings.TrimSpace(entry.filename); desc != "" {
			args = append(args, "description: "+typstString(desc))
		}
		if mimeType := sanitizeTypstMimeType(entry.mediaType); mimeType != "" {
			args = append(args, "mime-type: "+typstString(mimeType))
		}
		args = append(args, `relationship: "supplement"`)
		fmt.Fprintf(&b, "#pdf.attach(%s)\n", strings.Join(args, ", "))
	}
	b.WriteByte('\n')
	return b.String()
}

func buildMainTypst(ro resolvedOptions, attachmentLines, body string) string {
	var mainBuf strings.Builder
	mainBuf.WriteString("// Generated by DocFabric Typst Publisher (ADR-061)\n")
	mainBuf.WriteString(`#import "/template.typ": *` + "\n\n")
	mainBuf.WriteString("#show: docfabric-handbook.with(\n")
	fmt.Fprintf(&mainBuf, "  template: %s,\n", typstString(ro.template))
	fmt.Fprintf(&mainBuf, "  paper: %s,\n", typstString(ro.paper))
	fmt.Fprintf(&mainBuf, "  include-cover: %t,\n", ro.includeCover)
	fmt.Fprintf(&mainBuf, "  cover-title: %s,\n", typstString(ro.coverTitle))
	fmt.Fprintf(&mainBuf, "  cover-subtitle: %s,\n", typstString(ro.coverSubtitle))
	if absLogo := rootAbsPath(ro.coverLogoPath); absLogo != "" {
		fmt.Fprintf(&mainBuf, "  cover-logo: %s,\n", typstString(absLogo))
	} else {
		mainBuf.WriteString("  cover-logo: none,\n")
	}
	if absImg := rootAbsPath(ro.coverImagePath); absImg != "" {
		fmt.Fprintf(&mainBuf, "  cover-image: %s,\n", typstString(absImg))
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
	if attachmentLines != "" {
		mainBuf.WriteString(attachmentLines)
	}
	mainBuf.WriteString(body)
	return mainBuf.String()
}

func (g *generator) writeSingleDocument(b *strings.Builder, doc *transfer.ExportNode) {
	if doc == nil {
		return
	}
	blocks := g.docBlocks(doc)
	docLbl := docLabel(doc.DocumentID)
	if !g.ro.includeCover && doc.Title != "" && !startsWithH1(blocks) {
		fmt.Fprintf(b, "#heading(level: 1)[%s]", escapeTypstMarkup(doc.Title))
		if lbl, ok := g.claimLabel(docLbl); ok {
			fmt.Fprintf(b, " <%s>", lbl)
		}
		b.WriteString("\n\n")
	} else if lbl, ok := g.claimLabel(docLbl); ok {
		fmt.Fprintf(b, "#metadata(\"doc\") <%s>\n\n", lbl)
	}
	g.emitDocumentFile(b, doc, doc.Title, 0)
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
		// then emit the document heading at tree depth and include its body file.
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
		g.emitDocumentFile(b, n, title, depth)
		g.hasEmittedDoc = true
		g.inFreshFolderGroup = false

		if len(n.Children) > 0 {
			g.writeTreeNodes(b, n.Children, depth+1)
		}
	}
}

func (g *generator) emitDocumentFile(mainBody *strings.Builder, doc *transfer.ExportNode, title string, headingOffset int) {
	if doc == nil {
		return
	}
	g.headingTracker = transfer.NewHeadingTracker()
	blocks := g.docBlocks(doc)
	docIdx := len(g.docFiles)
	relPath := g.dedupSandboxPath(fmt.Sprintf("docs/%04d_%s.typ", docIdx, sanitizeDocFilenamePart(doc.DocumentID)))

	blockSources := make([]string, len(blocks))
	blockMeta := make([]BlockLineRange, len(blocks))
	var docDeclaredLabels []string
	docUsesMitex := false

	for blkIdx, blk := range blocks {
		var blkBuf strings.Builder
		var blkLabels []string
		g.activeBlockLabels = &blkLabels
		g.activeBlockMitex = false
		g.writeBlock(&blkBuf, doc, blk, renderCtx{headingOffset: headingOffset, allowLabels: true})
		g.activeBlockLabels = nil

		if g.activeBlockMitex {
			docUsesMitex = true
		}
		docDeclaredLabels = append(docDeclaredLabels, blkLabels...)
		hasMath, hasMedia, hasTable, isContainer := classifyBlockHazards(blk)

		blockSources[blkIdx] = blkBuf.String()
		blockMeta[blkIdx] = BlockLineRange{
			BlockIdx:       blkIdx,
			BlockID:        blk.ID,
			BlockType:      blk.Type,
			DeclaredLabels: blkLabels,
			UsesMitex:      g.activeBlockMitex,
			HasMath:        hasMath,
			HasMedia:       hasMedia,
			HasTable:       hasTable,
			IsContainer:    isContainer,
		}
	}

	docSource, ranges := assembleDocFileSource(blockSources, blockMeta, docUsesMitex)
	df := DocFile{
		Index:          docIdx,
		DocumentID:     doc.DocumentID,
		Title:          title,
		RelPath:        relPath,
		Source:         docSource,
		UsesMitex:      docUsesMitex,
		HeadingOffset:  headingOffset,
		DeclaredLabels: docDeclaredLabels,
		BlockRanges:    ranges,
		BlockSources:   blockSources,
		PreparedBlocks: blocks,
		Node:           doc,
	}
	g.docFiles = append(g.docFiles, df)
	g.files = append(g.files, SourceFile{RelPath: relPath, Data: []byte(docSource)})
	fmt.Fprintf(mainBody, "#include %s\n\n", typstString(rootAbsPath(relPath)))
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
		b.WriteString("#df-quote")
		writeBracketBlock(b, inner.String(), "")
		b.WriteString("\n\n")

	case "codeBlock":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		lang, _ := blk.Attrs["language"].(string)
		lang = sanitizeLang(lang)
		title, _ := blk.Attrs["title"].(string)
		title = strings.TrimSpace(title)
		var lines []string
		for _, inl := range blk.Inlines {
			if inl.Text != "" {
				lines = append(lines, inl.Text)
			}
		}
		// PDF export always expands code blocks and ignores viewport height so full content renders with no scrollbar.
		code := wrapCodeLines(strings.Join(lines, "\n"), 88)
		if title != "" {
			fmt.Fprintf(b, "#df-codeblock(%s, %s, title: %s)\n\n", typstString(lang), typstString(code), typstString(title))
		} else {
			fmt.Fprintf(b, "#df-codeblock(%s, %s)\n\n", typstString(lang), typstString(code))
		}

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
		g.writeImage(b, doc, blk, ctx)

	case "attachment":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		if blk.Unavailable || blk.Asset == nil {
			fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("附件", "Attachment")), escapeTypstMarkup(g.t("附件不可用", "Attachment unavailable")))
			return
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
			fmt.Fprintf(b, "#df-callout(%s, title: %s, ", typstString(k), typstString(transfer.CalloutLabel(k, docLocale)))
		} else {
			fmt.Fprintf(b, "#df-callout(%s, ", typstString(k))
		}
		writeBracketBlock(b, inner.String(), "")
		b.WriteString(")\n\n")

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
			fmt.Fprintf(b, "#df-step(%d, ", idx+1)
			writeBracketBlock(b, bodyStr, "")
			b.WriteString(")\n\n")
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
			fmt.Fprintf(b, "#df-tab(%s, ", typstString(label))
			writeBracketBlock(b, inner.String(), "")
			b.WriteString(")\n\n")
		}

	case "details":
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
		summary, _ := blk.Attrs["summary"].(string)
		if strings.TrimSpace(summary) == "" {
			summary = g.t("详情", "Details")
		}
		var inner strings.Builder
		g.writeBlocks(&inner, doc, blk.Content, ctx.enterContainer())
		fmt.Fprintf(b, "#df-details(%s, ", typstString(summary))
		writeBracketBlock(b, inner.String(), "")
		b.WriteString(")\n\n")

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
		refCtx := ctx
		refCtx.allowLabels = false
		if ctx.containerDepth >= kdoc.MaxStructuralNestingDepth {
			if strings.TrimSpace(title) != "" {
				fmt.Fprintf(b, "#text(weight: \"semibold\", fill: rgb(\"#334155\"))[%s]\n\n", escapeTypstMarkup(title))
			}
			g.writeBlocks(b, doc, blk.DocumentRefBlocks, refCtx)
			return
		}
		var inner strings.Builder
		g.writeBlocks(&inner, doc, blk.DocumentRefBlocks, refCtx.enterContainer())
		fmt.Fprintf(b, "#df-card(%s, ", typstString(title))
		writeBracketBlock(b, inner.String(), "")
		b.WriteString(")\n\n")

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
			g.activeBlockMitex = true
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
			docID := ""
			if doc != nil {
				docID = doc.DocumentID
			}
			g.bundle.AddWarning(transfer.ExportWarningMathDegraded, "complex mathBlock degraded to monospace box in PDF", docID)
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
			docID := ""
			if doc != nil {
				docID = doc.DocumentID
			}
			g.bundle.AddWarning(transfer.ExportWarningMermaidDegraded, "mermaidBlock exported as monospace diagram source card in PDF", docID)
		}
		fmt.Fprintf(b, "#df-codebox(%s, %s)\n\n", typstString(g.t("Mermaid 图表源码", "Mermaid Diagram Source")), typstString(strings.TrimRight(code, "\n")))

	case "columns":
		cols := make([]transfer.ResolvedBlock, 0, len(blk.Content))
		for _, c := range blk.Content {
			if c.Type == "column" {
				cols = append(cols, c)
			}
		}
		if len(cols) == 0 {
			return
		}
		g.emitBlockAnchor(b, doc, blk.ID, ctx.allowLabels)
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
			b.WriteString("  ")
			writeBracketBlock(b, bodyStr, "  ")
			b.WriteString(",\n")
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
	safeWrap := func(s string) string {
		if hasTrailingOddBackslashes(s) {
			return s + `\`
		}
		return s
	}
	if indentLevel > 0 {
		expr = fmt.Sprintf("#pad(left: %dpt)[%s]", indentLevel*16, safeWrap(expr))
	}
	switch align {
	case "center":
		fmt.Fprintf(b, "#align(center)[%s]", safeWrap(expr))
	case "right":
		fmt.Fprintf(b, "#align(right)[%s]", safeWrap(expr))
	case "left":
		fmt.Fprintf(b, "#align(left)[%s]", safeWrap(expr))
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
		b.WriteString("  ")
		writeBracketBlock(b, body, "  ")
		b.WriteString(",\n")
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
		if body != "" {
			body = boxSym + " " + body
		} else {
			body = boxSym
		}
		b.WriteString("  ")
		writeBracketBlock(b, body, "  ")
		b.WriteString(",\n")
	}
	b.WriteString(")\n")
}

func (g *generator) writeImage(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ctx renderCtx) {
	alt := transfer.EffectiveImageAltText(blk)
	align, _ := blk.Attrs["align"].(string)

	unavailableCard := func() {
		label := strings.TrimSpace(alt)
		if label == "" {
			label = g.t("图片不可用", "Image unavailable")
		} else {
			label = g.t("图片不可用: ", "Image unavailable: ") + label
		}
		fmt.Fprintf(b, "#df-card(%s, [%s])\n\n", typstString(g.t("图片", "Image")), escapeTypstMarkup(label))
	}

	if blk.Unavailable || blk.Asset == nil {
		unavailableCard()
		return
	}
	relPath, ok := g.assetFiles[blk.Asset.AssetID]
	if !ok || relPath == "" {
		if g.bundle != nil {
			docID := ""
			if doc != nil {
				docID = doc.DocumentID
			}
			g.bundle.AddWarning(transfer.ExportWarningImageUnavailable, "image asset invalid or unsupported during PDF export", docID)
		}
		unavailableCard()
		return
	}

	absPath := rootAbsPath(relPath)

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
			typAlign, typstString(absPath), reqWArg, reqHArg, capArg)
		return
	}

	var imgArgs []string
	imgArgs = append(imgArgs, typstString(absPath))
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
		imgExpr = fmt.Sprintf("box(width: auto, image(%s, fit: \"contain\"))", typstString(absPath))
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
			g.bundle.AddWarning(transfer.ExportWarningImageUnavailable, "drawing block unavailable during PDF export", doc.DocumentID)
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
	absPath := rootAbsPath(relPath)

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
			typAlign, typstString(absPath), reqWArg, reqHArg, capArg)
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

	imgExpr := fmt.Sprintf("box(width: auto, image(%s%s))", typstString(absPath), sizeArgs)
	if title != "" {
		fmt.Fprintf(b, "#df-figure(%s, %s, [%s])\n\n",
			typAlign, imgExpr, escapeTypstMarkup(title))
		return
	}
	fmt.Fprintf(b, "#block(above: 0.85em, below: 0.95em, width: 100%%, breakable: false, align(%s, %s))\n\n", typAlign, imgExpr)
}

func (g *generator) writeMermaidImage(b *strings.Builder, blk transfer.ResolvedBlock, relPath string, ctx renderCtx) {
	absPath := rootAbsPath(relPath)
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
			typAlign, typstString(absPath), reqWArg, reqHArg)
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
	imgExpr := fmt.Sprintf("box(width: auto, image(%s%s))", typstString(absPath), sizeArgs)
	fmt.Fprintf(b, "#block(above: 0.85em, below: 0.95em, width: 100%%, breakable: false, align(%s, %s))\n\n", typAlign, imgExpr)
}

type tableCellPlacement struct {
	cell    transfer.ResolvedBlock
	col     int
	colspan int
	rowspan int
}

// computeTableLayout maps each cell onto a collision-free grid, clamping
// header rowspans so they never cross into body rows and truncating colspans
// that collide with cells spanned from earlier rows.
func computeTableLayout(rows []transfer.ResolvedBlock, headerRowCount int) (int, [][]tableCellPlacement, map[[2]int]bool) {
	maxCols := 0
	occupied := make(map[[2]int]bool)
	placements := make([][]tableCellPlacement, len(rows))
	for rIdx, row := range rows {
		rowEnd := len(rows)
		if rIdx < headerRowCount {
			rowEnd = headerRowCount
		}
		cIdx := 0
		rowPlacements := make([]tableCellPlacement, 0, len(row.Content))
		for _, cell := range row.Content {
			for occupied[[2]int{rIdx, cIdx}] {
				cIdx++
			}
			colspan := clamp(intAttr(cell.Attrs, "colspan", 1), 1, 64)
			rowspan := max(1, intAttr(cell.Attrs, "rowspan", 1))
			if rIdx+rowspan > rowEnd {
				rowspan = max(1, rowEnd-rIdx)
			}
			availColspan := 1
			for availColspan < colspan && !occupied[[2]int{rIdx, cIdx + availColspan}] {
				availColspan++
			}
			colspan = availColspan
			for dr := 0; dr < rowspan; dr++ {
				for dc := 0; dc < colspan; dc++ {
					occupied[[2]int{rIdx + dr, cIdx + dc}] = true
				}
			}
			rowPlacements = append(rowPlacements, tableCellPlacement{
				cell:    cell,
				col:     cIdx,
				colspan: colspan,
				rowspan: rowspan,
			})
			if cIdx+colspan > maxCols {
				maxCols = cIdx + colspan
			}
			cIdx += colspan
		}
		placements[rIdx] = rowPlacements
	}
	if maxCols < 1 {
		maxCols = 1
	}
	return maxCols, placements, occupied
}

func (g *generator) writeTable(b *strings.Builder, doc *transfer.ExportNode, blk transfer.ResolvedBlock, ctx renderCtx) {
	rows := blk.Content
	if len(rows) == 0 {
		return
	}

	// Leading rows composed of tableHeader cells become repeatable table.header(repeat: true, ...).
	headerRowCount := tableHeaderRowCount(rows)

	maxCols, placements, occupied := computeTableLayout(rows, headerRowCount)

	// KDoc carries column widths on each cell as `colwidth` (one resolved CSS
	// px entry per spanned grid column); there is no table-level width list.
	// Derive one weight per grid column so Typst's `fr` units preserve the
	// authored ratios while scaling the table to the printable width.
	colWeights := make([]int, maxCols)
	for _, rowPlacements := range placements {
		for _, p := range rowPlacements {
			rawWidths, _ := p.cell.Attrs["colwidth"].([]any)
			for dc := 0; dc < p.colspan && dc < len(rawWidths); dc++ {
				if w := intFromAny(rawWidths[dc]); w > 0 && p.col+dc < maxCols && colWeights[p.col+dc] == 0 {
					colWeights[p.col+dc] = w
				}
			}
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

	useSizedWrapper := allSized && totalPx > 0
	if useSizedWrapper {
		fmt.Fprintf(b, "#df-sized-table(%.2fpt, table(\n  columns: (%s),\n  inset: 6pt,\n  stroke: %s,\n  align: left + top,\n",
			float64(totalPx)*0.75, strings.Join(colSpec, ", "), tblStroke)
	} else {
		fmt.Fprintf(b, "#table(\n  columns: (%s),\n  inset: 6pt,\n  stroke: %s,\n  align: left + top,\n",
			strings.Join(colSpec, ", "), tblStroke)
	}

	emitRow := func(rIdx int, indent string) {
		cIdx := 0
		for _, p := range placements[rIdx] {
			cell := p.cell
			var args []string
			if p.colspan > 1 {
				args = append(args, fmt.Sprintf("colspan: %d", p.colspan))
			}
			if p.rowspan > 1 {
				args = append(args, fmt.Sprintf("rowspan: %d", p.rowspan))
			}
			if bg, ok := cell.Attrs["backgroundColor"].(string); ok && bg != "" {
				fillHex := blendHexOnWhite(bg, intAttr(cell.Attrs, "backgroundOpacity", 100))
				args = append(args, fmt.Sprintf("fill: rgb(\"#%s\")", fillHex))
			} else if cell.Type == "tableHeader" {
				args = append(args, "fill: rgb(\"#F1F5F9\")")
			}

			cellCtx := ctx.enterTableCell()
			if rIdx < headerRowCount {
				// Repeating table.header rows are re-instantiated across page breaks
				// by Typst, so emitting <blk-...> inside them causes duplicate label errors.
				cellCtx.allowLabels = false
			}
			var cellBody strings.Builder
			g.writeBlocks(&cellBody, doc, cell.Content, cellCtx)
			bodyStr := strings.TrimSpace(cellBody.String())
			if cell.Type == "tableHeader" && bodyStr != "" {
				bodyStr = fmt.Sprintf("#set text(weight: \"bold\"); %s", bodyStr)
			}
			if len(args) > 0 {
				fmt.Fprintf(b, "%s  table.cell(%s)", indent, strings.Join(args, ", "))
			} else {
				fmt.Fprintf(b, "%s  ", indent)
			}
			writeBracketBlock(b, bodyStr, indent+"  ")
			b.WriteString(",\n")
			cIdx = p.col + p.colspan
		}
		// Pad trailing uncovered cells if a row had fewer cells.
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
			emitRow(rIdx, "  ")
		}
		b.WriteString("  ),\n")
	}
	for rIdx := headerRowCount; rIdx < len(rows); rIdx++ {
		emitRow(rIdx, "")
	}
	if useSizedWrapper {
		b.WriteString("))\n\n")
	} else {
		b.WriteString(")\n\n")
	}
}

func tableHeaderRowCount(rows []transfer.ResolvedBlock) int {
	count := 0
	for _, row := range rows {
		if rowHasHeader(row) {
			count++
		} else {
			break
		}
	}
	return count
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
			b.WriteString("#linebreak();")
		case "mention":
			name := inl.DisplayName
			if name == "" {
				name = inl.UserID
			}
			fmt.Fprintf(&b, "#text(weight: \"semibold\", fill: rgb(\"#1D4ED8\"))[\\@%s];", escapeTypstMarkup(name))
		case "inlineMath":
			if ok, _ := isSupportedMitexLatex(inl.Latex); ok {
				g.usesMitex = true
				g.activeBlockMitex = true
				fmt.Fprintf(&b, "#mi(%s);", typstString(strings.TrimSpace(inl.Latex)))
			} else {
				if g.bundle != nil {
					docID := ""
					if doc != nil {
						docID = doc.DocumentID
					}
					g.bundle.AddWarning(transfer.ExportWarningMathDegraded, "complex inlineMath degraded to monospace text in PDF", docID)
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
	return escapeLinebreakOrderedLists(b.String())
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
					g.recordReferencedLabel(lbl)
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
						g.recordReferencedLabel(lbl)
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
	if g.ro.template == string(transfer.PDFTemplateCompactPrint) {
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
		if blk.Type == "columns" {
			hasValidCol := false
			for _, c := range blk.Content {
				if c.Type == "column" {
					hasValidCol = true
					break
				}
			}
			if !hasValidCol {
				continue
			}
		}
		if blk.ID != "" && isLabelledBlockType(blk.Type) && !set[blk.ID] {
			set[blk.ID] = true
		}
		switch blk.Type {
		case "snippetRef", "documentRef", "heading", "paragraph", "codeBlock", "divider",
			"image", "drawingBlock", "attachment", "apiRef", "embed", "mathBlock", "mermaidBlock":
			// Leaf blocks or externally expanded references never emit <blk-...> anchors for children.
			continue
		case "columns":
			for _, c := range blk.Content {
				if c.Type == "column" && len(c.Content) > 0 {
					collectDirectBlockIDs(c.Content, set)
				}
			}
		case "bulletList", "orderedList", "taskList", "steps", "tabs":
			for _, item := range blk.Content {
				if len(item.Content) > 0 {
					collectDirectBlockIDs(item.Content, set)
				}
			}
		case "table":
			headerRows := tableHeaderRowCount(blk.Content)
			for rIdx := headerRows; rIdx < len(blk.Content); rIdx++ {
				for _, cell := range blk.Content[rIdx].Content {
					if len(cell.Content) > 0 {
						collectDirectBlockIDs(cell.Content, set)
					}
				}
			}
		default:
			if len(blk.Content) > 0 {
				collectDirectBlockIDs(blk.Content, set)
			}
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
		"columns",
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

// writeBracketBlock writes rawBody enclosed in `[...]` with newline isolation
// when non-empty, guaranteeing an even trailing backslash count so `\]` can
// never swallow the closing bracket.
func writeBracketBlock(b *strings.Builder, rawBody, closingIndent string) {
	body := strings.TrimSpace(rawBody)
	if body == "" {
		b.WriteString("[]")
		return
	}
	if hasTrailingOddBackslashes(body) {
		body += `\`
	}
	b.WriteByte('[')
	b.WriteByte('\n')
	b.WriteString(body)
	b.WriteByte('\n')
	b.WriteString(closingIndent)
	b.WriteByte(']')
}

func hasTrailingOddBackslashes(s string) bool {
	count := 0
	for i := len(s) - 1; i >= 0 && s[i] == '\\'; i-- {
		count++
	}
	return count%2 == 1
}

// escapeTypstMarkup escapes every Typst markup metacharacter so arbitrary user
// text (including `#import`, `$...$`, `<label>`, `@ref`, `//`, `/*`, `[...]`)
// renders literally and cannot inject Typst directives or code.
func escapeTypstMarkup(s string) string {
	if s == "" {
		return ""
	}
	s = strings.ToValidUTF8(s, "")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	var b strings.Builder
	b.Grow(len(s) + 8)
	for lineIdx, line := range lines {
		if lineIdx > 0 {
			b.WriteString("#linebreak();")
		}
		var lb strings.Builder
		lb.Grow(len(line) + 4)
		for _, r := range line {
			switch r {
			case '\\', '#', '$', '@', '<', '>', '[', ']', '*', '_', '`', '~', '=', '-', '+', '/':
				lb.WriteByte('\\')
				lb.WriteRune(r)
			default:
				if (r < 0x20 && r != '\t') || r == 0x7f {
					continue
				}
				lb.WriteRune(r)
			}
		}
		b.WriteString(escapeLeadingOrderedList(lb.String()))
	}
	return b.String()
}

func escapeLinebreakOrderedLists(s string) string {
	const sep = "#linebreak();"
	if !strings.Contains(s, sep) {
		return escapeLeadingOrderedList(s)
	}
	parts := strings.Split(s, sep)
	for i, part := range parts {
		parts[i] = escapeLeadingOrderedList(part)
	}
	return strings.Join(parts, sep)
}

func escapeLeadingOrderedList(s string) string {
	if s == "" {
		return ""
	}
	idx := 0
	for idx < len(s) {
		r, size := utf8.DecodeRuneInString(s[idx:])
		if !unicode.IsSpace(r) || r == '\n' || r == '\r' {
			break
		}
		idx += size
	}
	digitStart := idx
	for idx < len(s) && s[idx] >= '0' && s[idx] <= '9' {
		idx++
	}
	if idx == digitStart || idx >= len(s) || s[idx] != '.' {
		return s
	}
	dotIdx := idx
	afterDot := dotIdx + 1
	if afterDot < len(s) {
		nextRune, _ := utf8.DecodeRuneInString(s[afterDot:])
		if !unicode.IsSpace(nextRune) {
			return s
		}
	}
	return s[:dotIdx] + `\.` + s[afterDot:]
}

// typstString encodes s as a double-quoted Typst string literal with strict
// escaping of backslashes, quotes, newlines, and control characters.
func typstString(s string) string {
	s = strings.ToValidUTF8(s, "")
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
			if r < 0x20 || r == 0x7f {
				continue
			}
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

const maxExportListDepth = 8

// normalizeResolvedBlocksForExport performs bounded in-memory container
// flattening on over-deep or illegally nested containers (including expanded
// snippetRef/documentRef subtrees) without mutating bundle or database models.
func normalizeResolvedBlocksForExport(blocks []transfer.ResolvedBlock) []transfer.ResolvedBlock {
	return normalizeResolvedBlockList(blocks, false, false, false, 0, 0)
}

func normalizeResolvedBlockList(
	blocks []transfer.ResolvedBlock,
	inTable bool,
	inTabs bool,
	inColumns bool,
	structDepth int,
	listDepth int,
) []transfer.ResolvedBlock {
	if len(blocks) == 0 {
		return nil
	}
	out := make([]transfer.ResolvedBlock, 0, len(blocks))
	for _, blk := range blocks {
		if blk.Type == "column" {
			out = append(out, normalizeResolvedBlockList(blk.Content, inTable, inTabs, inColumns, structDepth, listDepth)...)
			continue
		}
		isStructural := kdoc.IsStructuralContainer(blk.Type)
		isNestedTable := blk.Type == "table" && inTable
		isNestedTabs := blk.Type == "tabs" && inTabs
		isNestedColumns := blk.Type == "columns" && inColumns
		isColumnsInTable := blk.Type == "columns" && inTable
		isOverDepth := isStructural && (structDepth+1 > kdoc.MaxStructuralNestingDepth)

		if isNestedTable || isNestedTabs || isNestedColumns || isColumnsInTable || isOverDepth {
			flattened := flattenResolvedStructuralBlock(blk)
			out = append(out, normalizeResolvedBlockList(flattened, inTable, inTabs, inColumns, structDepth, listDepth)...)
			continue
		}

		nextInTable := inTable || blk.Type == "table"
		nextInTabs := inTabs || blk.Type == "tabs"
		nextInColumns := inColumns || blk.Type == "columns"
		nextStructDepth := structDepth
		if isStructural {
			nextStructDepth++
		}

		copied := blk
		switch blk.Type {
		case "table":
			rows := make([]transfer.ResolvedBlock, len(blk.Content))
			for rIdx, row := range blk.Content {
				rowCopy := row
				cells := make([]transfer.ResolvedBlock, len(row.Content))
				for cIdx, cell := range row.Content {
					cellCopy := cell
					cellCopy.Content = normalizeResolvedBlockList(cell.Content, true, nextInTabs, nextInColumns, nextStructDepth, listDepth)
					cells[cIdx] = cellCopy
				}
				rowCopy.Content = cells
				rows[rIdx] = rowCopy
			}
			copied.Content = rows

		case "tabs":
			tabs := make([]transfer.ResolvedBlock, len(blk.Content))
			for tIdx, tab := range blk.Content {
				tabCopy := tab
				tabCopy.Content = normalizeResolvedBlockList(tab.Content, nextInTable, true, nextInColumns, nextStructDepth, listDepth)
				tabs[tIdx] = tabCopy
			}
			copied.Content = tabs

		case "columns":
			validCols := make([]transfer.ResolvedBlock, 0, len(blk.Content))
			for _, col := range blk.Content {
				if col.Type != "column" {
					continue
				}
				colCopy := col
				colCopy.Content = normalizeResolvedBlockList(col.Content, nextInTable, nextInTabs, true, nextStructDepth, listDepth)
				validCols = append(validCols, colCopy)
			}
			if len(validCols) == 0 {
				continue
			}
			if len(validCols) > 6 {
				sixth := make([]transfer.ResolvedBlock, 0, len(validCols[5].Content))
				sixth = append(sixth, validCols[5].Content...)
				for _, extra := range validCols[6:] {
					sixth = append(sixth, extra.Content...)
				}
				validCols[5].Content = sixth
				validCols = validCols[:6]
			}
			copied.Content = validCols

		case "steps":
			steps := make([]transfer.ResolvedBlock, len(blk.Content))
			for sIdx, step := range blk.Content {
				stepCopy := step
				stepCopy.Content = normalizeResolvedBlockList(step.Content, nextInTable, nextInTabs, nextInColumns, nextStructDepth, listDepth)
				steps[sIdx] = stepCopy
			}
			copied.Content = steps

		case "bulletList", "orderedList", "taskList":
			if listDepth >= maxExportListDepth {
				var flattened []transfer.ResolvedBlock
				for _, item := range blk.Content {
					flattened = append(flattened, item.Content...)
				}
				out = append(out, normalizeResolvedBlockList(flattened, inTable, inTabs, inColumns, structDepth, listDepth)...)
				continue
			}
			items := make([]transfer.ResolvedBlock, len(blk.Content))
			for iIdx, item := range blk.Content {
				itemCopy := item
				itemCopy.Content = normalizeResolvedBlockList(item.Content, nextInTable, nextInTabs, nextInColumns, structDepth, listDepth+1)
				items[iIdx] = itemCopy
			}
			copied.Content = items

		case "details", "callout", "blockquote":
			copied.Content = normalizeResolvedBlockList(blk.Content, nextInTable, nextInTabs, nextInColumns, nextStructDepth, listDepth)

		case "snippetRef":
			if !blk.Unavailable && len(blk.SnippetBlocks) > 0 {
				copied.SnippetBlocks = normalizeResolvedBlockList(blk.SnippetBlocks, inTable, inTabs, inColumns, structDepth, listDepth)
			}

		case "documentRef":
			if !blk.Unavailable && len(blk.DocumentRefBlocks) > 0 {
				refDepth := structDepth + 1
				if structDepth >= kdoc.MaxStructuralNestingDepth {
					refDepth = structDepth
				}
				copied.DocumentRefBlocks = normalizeResolvedBlockList(blk.DocumentRefBlocks, inTable, inTabs, inColumns, refDepth, listDepth)
			}

		default:
			if len(blk.Content) > 0 {
				copied.Content = normalizeResolvedBlockList(blk.Content, inTable, inTabs, inColumns, structDepth, listDepth)
			}
		}
		out = append(out, copied)
	}
	return out
}

func flattenResolvedStructuralBlock(blk transfer.ResolvedBlock) []transfer.ResolvedBlock {
	var collected []transfer.ResolvedBlock
	appendNonEmpty := func(blocks []transfer.ResolvedBlock) {
		for _, b := range blocks {
			if b.Type == "paragraph" && len(b.Inlines) == 0 {
				continue
			}
			collected = append(collected, b)
		}
	}

	switch blk.Type {
	case "table":
		for _, row := range blk.Content {
			for _, cell := range row.Content {
				appendNonEmpty(cell.Content)
			}
		}
	case "tabs":
		for _, tab := range blk.Content {
			if label, _ := tab.Attrs["label"].(string); strings.TrimSpace(label) != "" && strings.TrimSpace(label) != "Tab" {
				collected = append(collected, resolvedBoldParagraph(strings.TrimSpace(label)))
			}
			collected = append(collected, tab.Content...)
		}
	case "steps":
		for _, step := range blk.Content {
			collected = append(collected, step.Content...)
		}
	case "details":
		if summary, _ := blk.Attrs["summary"].(string); strings.TrimSpace(summary) != "" {
			collected = append(collected, resolvedBoldParagraph(strings.TrimSpace(summary)))
		}
		collected = append(collected, blk.Content...)
	case "columns":
		for _, col := range blk.Content {
			if col.Type == "column" {
				appendNonEmpty(col.Content)
			}
		}
	case "column":
		collected = append(collected, blk.Content...)
	default:
		collected = append(collected, blk.Content...)
	}
	return collected
}

func resolvedBoldParagraph(text string) transfer.ResolvedBlock {
	return transfer.ResolvedBlock{
		Type: "paragraph",
		Inlines: []transfer.ResolvedInline{
			{
				Type:  "text",
				Text:  text,
				Marks: []transfer.ResolvedMark{{Type: "bold"}},
			},
		},
	}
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

func docFileHeader(usesMitex bool) string {
	var b strings.Builder
	b.WriteString(`#import "/template.typ": *` + "\n")
	if usesMitex {
		b.WriteString(`#import "@preview/mitex:0.2.7": mitex, mi` + "\n")
	}
	b.WriteByte('\n')
	return b.String()
}

func assembleDocFileSource(blockSources []string, blockMeta []BlockLineRange, docUsesMitex bool) (string, []BlockLineRange) {
	var docBuf strings.Builder
	header := docFileHeader(docUsesMitex)
	docBuf.WriteString(header)
	curLine := 1 + strings.Count(header, "\n")

	ranges := make([]BlockLineRange, len(blockSources))
	for i, src := range blockSources {
		var meta BlockLineRange
		if i < len(blockMeta) {
			meta = blockMeta[i]
		}
		meta.BlockIdx = i
		if src == "" {
			meta.StartLine = 0
			meta.EndLine = 0
			ranges[i] = meta
			continue
		}
		newlines := strings.Count(src, "\n")
		meta.StartLine = curLine
		if strings.HasSuffix(src, "\n") {
			meta.EndLine = curLine + newlines - 1
			docBuf.WriteString(src)
			curLine += newlines
		} else {
			meta.EndLine = curLine + newlines
			docBuf.WriteString(src)
			docBuf.WriteByte('\n')
			curLine += newlines + 1
		}
		ranges[i] = meta
	}
	return docBuf.String(), ranges
}

func classifyBlockHazards(blk transfer.ResolvedBlock) (hasMath, hasMedia, hasTable, isContainer bool) {
	switch blk.Type {
	case "mathBlock":
		hasMath = true
	case "image", "drawingBlock", "mermaidBlock":
		hasMedia = true
	case "table":
		hasTable = true
		isContainer = true
	case "blockquote", "callout", "steps", "tabs", "details", "columns", "column",
		"documentRef", "snippetRef", "bulletList", "orderedList", "taskList", "listItem":
		isContainer = true
	}
	for _, inl := range blk.Inlines {
		if inl.Type == "inlineMath" {
			hasMath = true
			break
		}
	}
	for _, child := range blk.Content {
		m, med, tbl, cont := classifyBlockHazards(child)
		hasMath = hasMath || m
		hasMedia = hasMedia || med
		hasTable = hasTable || tbl
		isContainer = isContainer || cont
	}
	for _, child := range blk.SnippetBlocks {
		m, med, tbl, cont := classifyBlockHazards(child)
		hasMath = hasMath || m
		hasMedia = hasMedia || med
		hasTable = hasTable || tbl
		isContainer = isContainer || cont
	}
	for _, child := range blk.DocumentRefBlocks {
		m, med, tbl, cont := classifyBlockHazards(child)
		hasMath = hasMath || m
		hasMedia = hasMedia || med
		hasTable = hasTable || tbl
		isContainer = isContainer || cont
	}
	return hasMath, hasMedia, hasTable, isContainer
}

func renderDocFileWithDegradedBlocks(df DocFile, degraded map[int]bool, locale string) (string, []BlockLineRange) {
	docUsesMitex := false
	for i := range df.BlockSources {
		if !degraded[i] && i < len(df.BlockRanges) && df.BlockRanges[i].UsesMitex {
			docUsesMitex = true
			break
		}
	}
	sources := make([]string, len(df.BlockSources))
	metas := make([]BlockLineRange, len(df.BlockRanges))
	for i, src := range df.BlockSources {
		var meta BlockLineRange
		if i < len(df.BlockRanges) {
			meta = df.BlockRanges[i]
		}
		if degraded[i] {
			var blk transfer.ResolvedBlock
			if i < len(df.PreparedBlocks) {
				blk = df.PreparedBlocks[i]
			}
			sources[i] = renderDegradedBlockTypst(blk, meta.DeclaredLabels, locale)
			meta.UsesMitex = false
		} else {
			sources[i] = src
		}
		metas[i] = meta
	}
	return assembleDocFileSource(sources, metas, docUsesMitex)
}

func renderDegradedBlockTypst(blk transfer.ResolvedBlock, declaredLabels []string, locale string) string {
	var out strings.Builder
	for _, lbl := range declaredLabels {
		if lbl != "" {
			fmt.Fprintf(&out, "#metadata(\"blk\") <%s>\n", lbl)
		}
	}
	title := localizedText(locale, "内容块已简化展示", "Simplified Content")
	lines := extractSafePlainTextFromBlock(blk, locale)
	notice := localizedText(locale,
		"该内容块因 PDF 排版兼容问题已简化展示。",
		"This content block was simplified due to PDF layout compatibility.",
	)
	var cardBody strings.Builder
	fmt.Fprintf(&cardBody, "#text(size: 8.5pt, fill: rgb(\"#475569\"), %s)", typstString(notice))
	const maxLines = 12
	emitted := 0
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		cardBody.WriteString("\n#v(3pt)\n")
		fmt.Fprintf(&cardBody, "#text(%s)", typstString(truncateRunes(trimmed, 500)))
		emitted++
		if emitted >= maxLines {
			break
		}
	}
	fmt.Fprintf(&out, "#df-card(%s, ", typstString(title))
	writeBracketBlock(&out, cardBody.String(), "")
	out.WriteString(")\n\n")
	return out.String()
}

func renderDegradedDocumentPlainText(df DocFile, referencedLabels map[string]bool, locale string) string {
	var b strings.Builder
	b.WriteString(docFileHeader(false))
	for _, lbl := range df.DeclaredLabels {
		if lbl != "" && referencedLabels[lbl] {
			fmt.Fprintf(&b, "#metadata(\"blk\") <%s>\n", lbl)
		}
	}
	title := localizedText(locale, "兼容展示提示", "Compatibility Notice")
	notice := localizedText(locale,
		"本文档正文因 PDF 排版兼容问题已降级为纯文本安全展示。",
		"This document body was rendered as plain text due to PDF layout compatibility.",
	)
	fmt.Fprintf(&b, "#df-card(%s, [#text(%s)])\n\n", typstString(title), typstString(notice))
	for _, blk := range df.PreparedBlocks {
		for _, para := range extractSafePlainTextFromBlock(blk, locale) {
			trimmed := strings.TrimSpace(para)
			if trimmed == "" {
				continue
			}
			fmt.Fprintf(&b, "#text(%s)\n\n", typstString(trimmed))
		}
	}
	return b.String()
}

func extractSafePlainTextFromBlock(blk transfer.ResolvedBlock, locale string) []string {
	switch blk.Type {
	case "heading", "paragraph":
		if line := extractSafeInlinePlainText(blk.Inlines); line != "" {
			return []string{line}
		}
		return nil
	case "codeBlock":
		var parts []string
		for _, inl := range blk.Inlines {
			if strings.TrimSpace(inl.Text) != "" {
				parts = append(parts, inl.Text)
			}
		}
		if len(parts) > 0 {
			return []string{strings.Join(parts, "\n")}
		}
		return nil
	case "mathBlock":
		if latex, _ := blk.Attrs["latex"].(string); strings.TrimSpace(latex) != "" {
			return []string{strings.TrimSpace(latex)}
		}
		return nil
	case "mermaidBlock":
		if code, _ := blk.Attrs["code"].(string); strings.TrimSpace(code) != "" {
			return []string{strings.TrimSpace(code)}
		}
		return nil
	case "image":
		if blk.Unavailable || blk.Asset == nil {
			return []string{localizedText(locale, "图片不可用", "Image unavailable")}
		}
		if alt := strings.TrimSpace(transfer.EffectiveImageAltText(blk)); alt != "" {
			return []string{localizedText(locale, "图片: ", "Image: ") + alt}
		}
		return []string{localizedText(locale, "图片", "Image")}
	case "drawingBlock":
		if blk.Unavailable || blk.Drawing == nil {
			return []string{localizedText(locale, "画板不可用", "Drawing unavailable")}
		}
		if title := strings.TrimSpace(transfer.EffectiveDrawingTitle(blk)); title != "" {
			return []string{localizedText(locale, "画板: ", "Drawing: ") + title}
		}
		return []string{localizedText(locale, "画板", "Drawing")}
	case "attachment":
		if blk.Unavailable || blk.Asset == nil {
			return []string{localizedText(locale, "附件不可用", "Attachment unavailable")}
		}
		if name := strings.TrimSpace(blk.Asset.Filename); name != "" {
			return []string{localizedText(locale, "附件: ", "Attachment: ") + name}
		}
		return []string{localizedText(locale, "附件", "Attachment")}
	case "snippetRef":
		if blk.Unavailable {
			return []string{localizedText(locale, "引用片段不可用", "Snippet unavailable")}
		}
		var out []string
		for _, child := range blk.SnippetBlocks {
			out = append(out, extractSafePlainTextFromBlock(child, locale)...)
		}
		return out
	case "documentRef":
		if blk.Unavailable || len(blk.DocumentRefBlocks) == 0 {
			return []string{localizedText(locale, "引用内容不可用", "Referenced content unavailable")}
		}
		var out []string
		if title := strings.TrimSpace(blk.DocumentRefTitle); title != "" {
			out = append(out, localizedText(locale, "引用: ", "Reference: ")+title)
		}
		for _, child := range blk.DocumentRefBlocks {
			out = append(out, extractSafePlainTextFromBlock(child, locale)...)
		}
		return out
	case "apiRef":
		if blk.APIInfo != nil {
			if blk.APIInfo.Method != "" && blk.APIInfo.Path != "" {
				return []string{strings.TrimSpace(blk.APIInfo.Title + " " + blk.APIInfo.Method + " " + blk.APIInfo.Path)}
			}
			if blk.APIInfo.Title != "" {
				return []string{blk.APIInfo.Title}
			}
		}
		return []string{localizedText(locale, "API 引用", "API Reference")}
	case "embed":
		provider, _ := blk.Attrs["provider"].(string)
		resID, _ := blk.Attrs["resourceId"].(string)
		if provider == "youtube" && resID != "" {
			return []string{"https://www.youtube.com/watch?v=" + resID}
		}
		if provider == "vimeo" && resID != "" {
			return []string{"https://vimeo.com/" + resID}
		}
		return []string{localizedText(locale, "嵌入内容不可用", "Embed unavailable")}
	case "table":
		var out []string
		for _, row := range blk.Content {
			var cellTexts []string
			for _, cell := range row.Content {
				parts := extractSafePlainTextFromBlocks(cell.Content, locale)
				if joined := strings.Join(parts, " "); joined != "" {
					cellTexts = append(cellTexts, joined)
				}
			}
			if len(cellTexts) > 0 {
				out = append(out, strings.Join(cellTexts, " | "))
			}
		}
		return out
	case "tabs":
		var out []string
		for _, tab := range blk.Content {
			if label, _ := tab.Attrs["label"].(string); strings.TrimSpace(label) != "" {
				out = append(out, strings.TrimSpace(label))
			}
			out = append(out, extractSafePlainTextFromBlocks(tab.Content, locale)...)
		}
		return out
	case "details":
		var out []string
		if summary, _ := blk.Attrs["summary"].(string); strings.TrimSpace(summary) != "" {
			out = append(out, strings.TrimSpace(summary))
		}
		out = append(out, extractSafePlainTextFromBlocks(blk.Content, locale)...)
		return out
	case "taskItem":
		checked, _ := blk.Attrs["checked"].(bool)
		prefix := "[ ] "
		if checked {
			prefix = "[x] "
		}
		childLines := extractSafePlainTextFromBlocks(blk.Content, locale)
		if len(childLines) == 0 {
			return []string{strings.TrimSpace(prefix)}
		}
		childLines[0] = prefix + childLines[0]
		return childLines
	default:
		var out []string
		if line := extractSafeInlinePlainText(blk.Inlines); line != "" {
			out = append(out, line)
		}
		out = append(out, extractSafePlainTextFromBlocks(blk.Content, locale)...)
		return out
	}
}

func extractSafePlainTextFromBlocks(blocks []transfer.ResolvedBlock, locale string) []string {
	var out []string
	for _, blk := range blocks {
		out = append(out, extractSafePlainTextFromBlock(blk, locale)...)
	}
	return out
}

func extractSafeInlinePlainText(inlines []transfer.ResolvedInline) string {
	var b strings.Builder
	for _, inl := range inlines {
		switch inl.Type {
		case "hardBreak":
			b.WriteByte(' ')
		case "mention":
			name := strings.TrimSpace(inl.DisplayName)
			if name == "" {
				name = strings.TrimSpace(inl.UserID)
			}
			if name != "" {
				b.WriteByte('@')
				b.WriteString(name)
			}
		case "inlineMath":
			b.WriteString(strings.TrimSpace(inl.Latex))
		case "text":
			b.WriteString(inl.Text)
		}
	}
	return strings.TrimSpace(b.String())
}

func truncateRunes(s string, maxLen int) string {
	if maxLen <= 0 || s == "" {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	return string(runes[:maxLen]) + "..."
}
