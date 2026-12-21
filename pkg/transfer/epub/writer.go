package epub

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image/png"
	"path"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/pkg/transfer"
	"golang.org/x/image/webp"
)

const MediaType = "application/epub+zip"

var deterministicModTime = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// Options controls EPUB 3 space export generation.
type Options struct {
	BookTitle       string
	Subtitle        string
	Modified        time.Time
	EpubOptions     *transfer.EPUBOptions
	CoverLogoAsset  *transfer.ExportAsset
	CoverImageAsset *transfer.ExportAsset
	// OnProgress reports completed/total document rendering progress when set.
	OnProgress func(current, total int)
}

// ExportSingleDocument builds a single-document ExportBundle and serializes it into an EPUB 3 archive.
func ExportSingleDocument(ctx context.Context, doc *transfer.DocumentContent, resolver transfer.Resolver, opts Options) (*Result, error) {
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, doc, resolver)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(opts.BookTitle) == "" && doc != nil {
		opts.BookTitle = doc.Title
	}
	return ExportSpaceWithResolver(ctx, bundle, opts, resolver)
}

// ExportSpaceWithResolver resolves optional cover logo/image assets (including
// Space cover inheritance via CoverImageMode) and generates the EPUB 3 book.
func ExportSpaceWithResolver(ctx context.Context, bundle *transfer.ExportBundle, opts Options, resolver transfer.Resolver) (*Result, error) {
	if bundle == nil || bundle.DocumentCount == 0 || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}
	includeCover := true
	if opts.EpubOptions != nil && opts.EpubOptions.IncludeCover != nil {
		includeCover = *opts.EpubOptions.IncludeCover
	}
	if includeCover {
		var coverMode *transfer.CoverImageMode
		var explicitCoverID transfer.Optional[string]
		var explicitLogoID transfer.Optional[string]
		if opts.EpubOptions != nil {
			coverMode = opts.EpubOptions.CoverImageMode
			explicitCoverID = opts.EpubOptions.CoverImageAssetID
			explicitLogoID = opts.EpubOptions.CoverLogoAssetID
		}
		if opts.CoverLogoAsset == nil {
			if logoID, ok := explicitLogoID.Get(); ok {
				opts.CoverLogoAsset = transfer.ResolveOptionalCoverAsset(ctx, resolver, logoID, "cover logo", bundle)
			}
		}
		if opts.CoverImageAsset == nil {
			if coverID := transfer.ResolveCoverImageAssetID(coverMode, explicitCoverID, bundle.SpaceCoverImageAssetID, true); coverID != "" {
				opts.CoverImageAsset = transfer.ResolveOptionalCoverAsset(ctx, resolver, coverID, "cover image", bundle)
			}
		}
	}
	return ExportSpace(bundle, opts)
}

// Result holds the serialized .epub bytes and HTTP metadata.
type Result struct {
	Data      []byte
	MediaType string
	Filename  string
}

type manifestItem struct {
	ID         string
	Href       string // relative to OEBPS/
	MediaType  string
	Properties string
	Data       []byte
}

type tocNode struct {
	Title    string
	Href     string // relative to OEBPS/, e.g. "chapters/doc-001.xhtml" or "chapters/doc-001.xhtml#blk-..."
	Children []*tocNode
}

// ExportSpace serializes a pruned, permission-trimmed Space/subtree ExportBundle
// into a valid EPUB 3.3 (+ EPUB 2 NCX compatibility) archive.
func ExportSpace(bundle *transfer.ExportBundle, opts Options) (*Result, error) {
	if bundle == nil || bundle.DocumentCount == 0 || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}

	modified := opts.Modified
	if modified.IsZero() {
		modified = time.Now().UTC()
	}

	includeCover := true
	if opts.EpubOptions != nil && opts.EpubOptions.IncludeCover != nil {
		includeCover = *opts.EpubOptions.IncludeCover
	}

	lang := normalizeLang(bundle.Locale)
	bookTitle := strings.TrimSpace(opts.BookTitle)
	if bookTitle == "" && opts.EpubOptions != nil {
		if title, ok := opts.EpubOptions.CoverTitle.Get(); ok {
			bookTitle = strings.TrimSpace(title)
		}
	}
	if bookTitle == "" {
		bookTitle = strings.TrimSpace(bundle.SpaceName)
	}
	if bookTitle == "" {
		bookTitle = "DocFabric Book"
	}
	subtitle := strings.TrimSpace(opts.Subtitle)
	if subtitle == "" {
		if opts.EpubOptions != nil && opts.EpubOptions.CoverSubtitle.IsSpecified() {
			if sub, ok := opts.EpubOptions.CoverSubtitle.Get(); ok {
				subtitle = strings.TrimSpace(sub)
			}
		} else {
			subtitle = strings.TrimSpace(bundle.ProjectName)
		}
	}
	creator := subtitle
	if creator == "" {
		creator = "DocFabric"
	}
	coverFooter := ""
	if opts.EpubOptions != nil {
		if footer, ok := opts.EpubOptions.CoverFooterText.Get(); ok {
			coverFooter = strings.TrimSpace(footer)
		}
	}

	// 1. Pre-index direct block IDs per document for internal/cross-doc links.
	directBlocks := make(map[string]map[string]bool, len(bundle.OrderedDocs))
	for _, doc := range bundle.OrderedDocs {
		set := make(map[string]bool)
		collectDirectBlockIDs(doc.ResolvedBlocks, set)
		directBlocks[doc.DocumentID] = set
	}

	// 2. Stage assets (transcoding WebP -> PNG for universal reader compatibility)
	//    and pre-rendered Mermaid PNGs.
	assetPaths := make(map[string]string, len(bundle.Assets))
	assetManifestIdx := make(map[string]int, len(bundle.Assets))
	drawingPaths := make(map[string]string, len(bundle.Drawings))
	mermaidPaths := make(map[string]string, len(bundle.MermaidRenders))
	var mediaManifest []manifestItem
	usedAssetHrefs := make(map[string]bool)

	assetSeq := 0
	for _, assetID := range bundle.AssetOrder {
		asset := bundle.Assets[assetID]
		if asset == nil || len(asset.Data) == 0 {
			continue
		}
		assetSeq++
		rel, mt, data := prepareEpubAsset(asset.ZipPath, asset.MediaType, asset.Data, usedAssetHrefs)
		assetPaths[assetID] = rel
		assetManifestIdx[assetID] = len(mediaManifest)
		mediaManifest = append(mediaManifest, manifestItem{
			ID:        fmt.Sprintf("asset-%03d", assetSeq),
			Href:      rel,
			MediaType: mt,
			Data:      data,
		})
	}

	var coverLogoHref, coverImageHref, coverImageManifestID string
	if includeCover {
		if opts.CoverLogoAsset != nil && len(opts.CoverLogoAsset.Data) > 0 {
			if existing, ok := assetPaths[opts.CoverLogoAsset.AssetID]; ok {
				coverLogoHref = existing
			} else {
				ext := extForEpubAsset(opts.CoverLogoAsset.Filename, opts.CoverLogoAsset.MediaType)
				rel, mt, data := prepareEpubAsset("assets/cover-logo"+ext, opts.CoverLogoAsset.MediaType, opts.CoverLogoAsset.Data, usedAssetHrefs)
				coverLogoHref = rel
				mediaManifest = append(mediaManifest, manifestItem{
					ID:        "cover-logo",
					Href:      rel,
					MediaType: mt,
					Data:      data,
				})
			}
		}
		if opts.CoverImageAsset != nil && len(opts.CoverImageAsset.Data) > 0 {
			if idx, ok := assetManifestIdx[opts.CoverImageAsset.AssetID]; ok {
				mediaManifest[idx].Properties = "cover-image"
				coverImageManifestID = mediaManifest[idx].ID
				coverImageHref = mediaManifest[idx].Href
			} else {
				ext := extForEpubAsset(opts.CoverImageAsset.Filename, opts.CoverImageAsset.MediaType)
				rel, mt, data := prepareEpubAsset("assets/cover-image"+ext, opts.CoverImageAsset.MediaType, opts.CoverImageAsset.Data, usedAssetHrefs)
				coverImageManifestID = "cover-image"
				coverImageHref = rel
				mediaManifest = append(mediaManifest, manifestItem{
					ID:         coverImageManifestID,
					Href:       rel,
					MediaType:  mt,
					Properties: "cover-image",
					Data:       data,
				})
			}
		}
	}
	mermaidSeq := 0
	for _, sha := range bundle.MermaidRenderOrder {
		mr := bundle.MermaidRenders[sha]
		if mr == nil || len(mr.Data) == 0 {
			continue
		}
		mermaidSeq++
		short := sha
		if len(short) > 16 {
			short = short[:16]
		}
		rel := uniqueAssetHref("assets/mermaid-"+short+".png", usedAssetHrefs)
		mermaidPaths[sha] = rel
		mediaManifest = append(mediaManifest, manifestItem{
			ID:        fmt.Sprintf("mermaid-%03d", mermaidSeq),
			Href:      rel,
			MediaType: "image/png",
			Data:      mr.Data,
		})
	}
	drawingSeq := 0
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
			drawingSeq++
			rel := uniqueAssetHref(svgPath, usedAssetHrefs)
			drawingPaths[drKey] = rel
			mediaManifest = append(mediaManifest, manifestItem{
				ID:        fmt.Sprintf("drawing-%03d", drawingSeq),
				Href:      rel,
				MediaType: "image/svg+xml",
				Data:      dr.SvgData,
			})
			continue
		}
		if len(dr.PngData) > 0 {
			drawingSeq++
			pngPath := strings.TrimSuffix(svgPath, ".svg") + ".png"
			if pngPath == svgPath {
				pngPath = svgPath + ".png"
			}
			rel := uniqueAssetHref(pngPath, usedAssetHrefs)
			drawingPaths[drKey] = rel
			mediaManifest = append(mediaManifest, manifestItem{
				ID:        fmt.Sprintf("drawing-%03d", drawingSeq),
				Href:      rel,
				MediaType: "image/png",
				Data:      dr.PngData,
			})
		}
	}

	// 3. Assign deterministic chapter/section file paths across the Space tree
	//    so cross-document documentLink resolution knows every target path upfront.
	chapterFiles := make(map[string]string, len(bundle.OrderedDocs)) // docID -> "chapters/doc-001.xhtml"
	chapterRelFromChapters := make(map[string]string, len(bundle.OrderedDocs))
	sectionFiles := make(map[string]string)
	sectionRelFromChapters := make(map[string]string)

	docSeq := 0
	secSeq := 0
	var assignPaths func(nodes []*transfer.ExportNode)
	assignPaths = func(nodes []*transfer.ExportNode) {
		for _, n := range nodes {
			if n == nil {
				continue
			}
			if n.Kind == transfer.NodeKindFolder {
				secSeq++
				name := fmt.Sprintf("sec-%03d.xhtml", secSeq)
				sectionFiles[n.ID] = "chapters/" + name
				sectionRelFromChapters[n.ID] = name
				assignPaths(n.Children)
				continue
			}
			docSeq++
			name := fmt.Sprintf("doc-%03d.xhtml", docSeq)
			chapterFiles[n.DocumentID] = "chapters/" + name
			chapterRelFromChapters[n.DocumentID] = name
			assignPaths(n.Children)
		}
	}
	assignPaths(bundle.Nodes)

	// 4. Render every section and document XHTML page in reading order and build
	//    the hierarchical TOC tree.
	totalDocs := len(bundle.OrderedDocs)
	renderedDocs := 0
	var spineItems []manifestItem
	var renderTree func(nodes []*transfer.ExportNode, depth int) []*tocNode
	renderTree = func(nodes []*transfer.ExportNode, depth int) []*tocNode {
		var tocOut []*tocNode
		for _, n := range nodes {
			if n == nil {
				continue
			}
			if n.Kind == transfer.NodeKindFolder {
				title := folderDisplayTitle(n)
				secHref := sectionFiles[n.ID]
				secID := validXMLID(strings.TrimSuffix(path.Base(secHref), ".xhtml"))
				secBytes := renderSectionXHTML(title, lang, n.Children, sectionRelFromChapters, chapterRelFromChapters)
				spineItems = append(spineItems, manifestItem{
					ID:        secID,
					Href:      secHref,
					MediaType: "application/xhtml+xml",
					Data:      secBytes,
				})
				children := renderTree(n.Children, depth+1)
				tocOut = append(tocOut, &tocNode{
					Title:    title,
					Href:     secHref,
					Children: children,
				})
				continue
			}

			title := docDisplayTitle(n)
			chapHref := chapterFiles[n.DocumentID]
			chapID := validXMLID(strings.TrimSuffix(path.Base(chapHref), ".xhtml"))
			out := renderChapterXHTML(
				bundle,
				n,
				max(0, depth-1),
				chapterRelFromChapters,
				assetPaths,
				drawingPaths,
				mermaidPaths,
				directBlocks,
				lang,
			)
			props := ""
			if out.UsedMathML {
				props = "mathml"
			}
			spineItems = append(spineItems, manifestItem{
				ID:         chapID,
				Href:       chapHref,
				MediaType:  "application/xhtml+xml",
				Properties: props,
				Data:       out.XHTML,
			})
			renderedDocs++
			if opts.OnProgress != nil {
				opts.OnProgress(renderedDocs, totalDocs)
			}

			node := &tocNode{
				Title: title,
				Href:  chapHref,
			}
			for _, h := range out.Headings {
				node.Children = append(node.Children, &tocNode{
					Title: h.Title,
					Href:  chapHref + "#" + h.ID,
				})
			}
			childNodes := renderTree(n.Children, depth+1)
			node.Children = append(node.Children, childNodes...)
			tocOut = append(tocOut, node)
		}
		return tocOut
	}
	tocTree := renderTree(bundle.Nodes, 1)

	bookID := buildBookIdentifier(bundle)
	var coverBytes []byte
	if includeCover {
		coverBytes = renderCoverXHTML(coverRenderInput{
			Title:      bookTitle,
			Subtitle:   subtitle,
			Locale:     bundle.Locale,
			Modified:   modified,
			Lang:       lang,
			LogoHref:   coverLogoHref,
			ImageHref:  coverImageHref,
			FooterText: coverFooter,
		})
	}
	navBytes := renderNavXHTML(bookTitle, lang, tocTree, includeCover)
	ncxBytes := renderTocNCX(bookID, bookTitle, tocTree)
	opfBytes := renderContentOPF(bookID, bookTitle, creator, lang, modified, includeCover, coverImageManifestID, spineItems, mediaManifest)

	// 5. Package into deterministic ZIP with uncompressed `mimetype` first.
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	if err := writeStoredEntry(zw, "mimetype", []byte(MediaType)); err != nil {
		return nil, err
	}
	if err := writeDeflatedEntry(zw, "META-INF/container.xml", []byte(containerXML)); err != nil {
		return nil, err
	}
	if err := writeDeflatedEntry(zw, "OEBPS/content.opf", opfBytes); err != nil {
		return nil, err
	}
	if err := writeDeflatedEntry(zw, "OEBPS/nav.xhtml", navBytes); err != nil {
		return nil, err
	}
	if err := writeDeflatedEntry(zw, "OEBPS/toc.ncx", ncxBytes); err != nil {
		return nil, err
	}
	if err := writeDeflatedEntry(zw, "OEBPS/styles/book.css", []byte(bookCSS)); err != nil {
		return nil, err
	}
	if includeCover {
		if err := writeDeflatedEntry(zw, "OEBPS/cover.xhtml", coverBytes); err != nil {
			return nil, err
		}
	}
	for _, item := range spineItems {
		if err := writeDeflatedEntry(zw, "OEBPS/"+item.Href, item.Data); err != nil {
			return nil, err
		}
	}
	for _, item := range mediaManifest {
		if err := writeDeflatedEntry(zw, "OEBPS/"+item.Href, item.Data); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}

	baseName, _ := transfer.SanitizeFilename(bookTitle, "space-export")
	return &Result{
		Data:      buf.Bytes(),
		MediaType: MediaType,
		Filename:  strings.TrimSuffix(baseName, ".epub") + ".epub",
	}, nil
}

const containerXML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`

type coverRenderInput struct {
	Title      string
	Subtitle   string
	Locale     string
	Modified   time.Time
	Lang       string
	LogoHref   string
	ImageHref  string
	FooterText string
}

func renderCoverXHTML(in coverRenderInput) []byte {
	var body strings.Builder
	body.WriteString("<section class=\"df-cover\">\n")
	if in.LogoHref != "" {
		fmt.Fprintf(&body, "  <div class=\"df-cover-logo-wrap\"><img class=\"df-cover-logo\" src=\"%s\" alt=\"Logo\"/></div>\n",
			xmlEscapeAttr(in.LogoHref))
	}
	if in.Subtitle != "" {
		fmt.Fprintf(&body, "  <p class=\"df-cover-kicker\">%s</p>\n", xmlEscapeText(in.Subtitle))
	}
	fmt.Fprintf(&body, "  <h1 class=\"df-cover-title\">%s</h1>\n", xmlEscapeText(in.Title))
	if in.ImageHref != "" {
		fmt.Fprintf(&body, "  <div class=\"df-cover-image-wrap\"><img class=\"df-cover-image\" src=\"%s\" alt=\"%s\"/></div>\n",
			xmlEscapeAttr(in.ImageHref), xmlEscapeAttr(in.Title))
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(in.Lang)), "zh") {
		fmt.Fprintf(&body, "  <p class=\"df-cover-meta\">语言：%s · 导出日期：%s</p>\n",
			xmlEscapeText(in.Locale), xmlEscapeText(in.Modified.UTC().Format("2006-01-02")))
	} else {
		fmt.Fprintf(&body, "  <p class=\"df-cover-meta\">Language: %s · Exported: %s</p>\n",
			xmlEscapeText(in.Locale), xmlEscapeText(in.Modified.UTC().Format("2006-01-02")))
	}
	if in.FooterText != "" {
		fmt.Fprintf(&body, "  <p class=\"df-cover-footer\">%s</p>\n", xmlEscapeText(in.FooterText))
	}
	body.WriteString("</section>\n")
	return []byte(wrapXHTMLDocument(in.Title, in.Lang, "styles/book.css", body.String()))
}

func renderNavXHTML(bookTitle, lang string, toc []*tocNode, includeCover bool) []byte {
	tocLabel := "Table of Contents"
	coverLabel := "Cover"
	landmarksLabel := "Landmarks"
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lang)), "zh") {
		tocLabel = "目录"
		coverLabel = "封面"
		landmarksLabel = "导航"
	}

	var body strings.Builder
	fmt.Fprintf(&body, "<nav epub:type=\"toc\" id=\"toc\">\n  <h1>%s</h1>\n", xmlEscapeText(tocLabel))
	writeNavList(&body, toc, "  ")
	body.WriteString("</nav>\n")
	fmt.Fprintf(&body, "<nav epub:type=\"landmarks\" id=\"landmarks\" hidden=\"hidden\">\n  <h2>%s</h2>\n  <ol>\n", xmlEscapeText(landmarksLabel))
	if includeCover {
		fmt.Fprintf(&body, "    <li><a epub:type=\"cover\" href=\"cover.xhtml\">%s</a></li>\n", xmlEscapeText(coverLabel))
	}
	fmt.Fprintf(&body, "    <li><a epub:type=\"toc\" href=\"nav.xhtml\">%s</a></li>\n", xmlEscapeText(tocLabel))
	if first := firstContentHref(toc); first != "" {
		bodymatter := "Start Reading"
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lang)), "zh") {
			bodymatter = "开始阅读"
		}
		fmt.Fprintf(&body, "    <li><a epub:type=\"bodymatter\" href=\"%s\">%s</a></li>\n", xmlEscapeAttr(first), xmlEscapeText(bodymatter))
	}
	body.WriteString("  </ol>\n</nav>\n")
	return []byte(wrapXHTMLDocument(bookTitle+" — "+tocLabel, lang, "styles/book.css", body.String()))
}

func writeNavList(b *strings.Builder, nodes []*tocNode, indent string) {
	if len(nodes) == 0 {
		return
	}
	b.WriteString(indent + "<ol>\n")
	for _, n := range nodes {
		if n == nil {
			continue
		}
		fmt.Fprintf(b, "%s  <li>\n%s    <a href=\"%s\">%s</a>\n",
			indent, indent, xmlEscapeAttr(n.Href), xmlEscapeText(n.Title))
		if len(n.Children) > 0 {
			writeNavList(b, n.Children, indent+"    ")
		}
		b.WriteString(indent + "  </li>\n")
	}
	b.WriteString(indent + "</ol>\n")
}

func firstContentHref(nodes []*tocNode) string {
	for _, n := range nodes {
		if n != nil && n.Href != "" {
			return n.Href
		}
	}
	return ""
}

func renderTocNCX(bookID, bookTitle string, toc []*tocNode) []byte {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	b.WriteString(`<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">` + "\n")
	b.WriteString("  <head>\n")
	fmt.Fprintf(&b, `    <meta name="dtb:uid" content="%s"/>`+"\n", xmlEscapeAttr(bookID))
	fmt.Fprintf(&b, `    <meta name="dtb:depth" content="%d"/>`+"\n", maxTocDepth(toc))
	b.WriteString(`    <meta name="dtb:totalPageCount" content="0"/>` + "\n")
	b.WriteString(`    <meta name="dtb:maxPageNumber" content="0"/>` + "\n")
	b.WriteString("  </head>\n")
	fmt.Fprintf(&b, "  <docTitle><text>%s</text></docTitle>\n", xmlEscapeText(bookTitle))
	b.WriteString("  <navMap>\n")

	playOrder := 0
	var writePoints func(nodes []*tocNode, indent string)
	writePoints = func(nodes []*tocNode, indent string) {
		for _, n := range nodes {
			if n == nil || n.Href == "" {
				continue
			}
			playOrder++
			fmt.Fprintf(&b, "%s<navPoint id=\"navpoint-%d\" playOrder=\"%d\">\n", indent, playOrder, playOrder)
			fmt.Fprintf(&b, "%s  <navLabel><text>%s</text></navLabel>\n", indent, xmlEscapeText(n.Title))
			fmt.Fprintf(&b, "%s  <content src=\"%s\"/>\n", indent, xmlEscapeAttr(n.Href))
			if len(n.Children) > 0 {
				writePoints(n.Children, indent+"  ")
			}
			fmt.Fprintf(&b, "%s</navPoint>\n", indent)
		}
	}
	writePoints(toc, "    ")
	b.WriteString("  </navMap>\n</ncx>\n")
	return []byte(b.String())
}

func maxTocDepth(nodes []*tocNode) int {
	best := 0
	for _, n := range nodes {
		if n == nil {
			continue
		}
		d := 1 + maxTocDepth(n.Children)
		if d > best {
			best = d
		}
	}
	if best == 0 {
		return 1
	}
	return best
}

func renderContentOPF(
	bookID, title, creator, lang string,
	modified time.Time,
	includeCover bool,
	coverImageManifestID string,
	spineItems []manifestItem,
	mediaManifest []manifestItem,
) []byte {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	fmt.Fprintf(&b, `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="%s">`+"\n", xmlEscapeAttr(lang))
	b.WriteString(`  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">` + "\n")
	fmt.Fprintf(&b, `    <dc:identifier id="bookid">%s</dc:identifier>`+"\n", xmlEscapeText(bookID))
	fmt.Fprintf(&b, `    <dc:title>%s</dc:title>`+"\n", xmlEscapeText(title))
	fmt.Fprintf(&b, `    <dc:creator>%s</dc:creator>`+"\n", xmlEscapeText(creator))
	fmt.Fprintf(&b, `    <dc:language>%s</dc:language>`+"\n", xmlEscapeText(lang))
	fmt.Fprintf(&b, `    <meta property="dcterms:modified">%s</meta>`+"\n", modified.UTC().Format("2006-01-02T15:04:05Z"))
	if includeCover && coverImageManifestID != "" {
		fmt.Fprintf(&b, `    <meta name="cover" content="%s"/>`+"\n", xmlEscapeAttr(coverImageManifestID))
	}
	b.WriteString("  </metadata>\n")

	b.WriteString("  <manifest>\n")
	b.WriteString(`    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` + "\n")
	b.WriteString(`    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>` + "\n")
	b.WriteString(`    <item id="css" href="styles/book.css" media-type="text/css"/>` + "\n")
	if includeCover {
		b.WriteString(`    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>` + "\n")
	}
	for _, item := range spineItems {
		if item.Properties != "" {
			fmt.Fprintf(&b, `    <item id="%s" href="%s" media-type="%s" properties="%s"/>`+"\n",
				xmlEscapeAttr(item.ID), xmlEscapeAttr(item.Href), xmlEscapeAttr(item.MediaType), xmlEscapeAttr(item.Properties))
		} else {
			fmt.Fprintf(&b, `    <item id="%s" href="%s" media-type="%s"/>`+"\n",
				xmlEscapeAttr(item.ID), xmlEscapeAttr(item.Href), xmlEscapeAttr(item.MediaType))
		}
	}
	for _, item := range mediaManifest {
		if item.Properties != "" {
			fmt.Fprintf(&b, `    <item id="%s" href="%s" media-type="%s" properties="%s"/>`+"\n",
				xmlEscapeAttr(item.ID), xmlEscapeAttr(item.Href), xmlEscapeAttr(item.MediaType), xmlEscapeAttr(item.Properties))
		} else {
			fmt.Fprintf(&b, `    <item id="%s" href="%s" media-type="%s"/>`+"\n",
				xmlEscapeAttr(item.ID), xmlEscapeAttr(item.Href), xmlEscapeAttr(item.MediaType))
		}
	}
	b.WriteString("  </manifest>\n")

	b.WriteString(`  <spine toc="ncx">` + "\n")
	if includeCover {
		b.WriteString(`    <itemref idref="cover"/>` + "\n")
	}
	b.WriteString(`    <itemref idref="nav"/>` + "\n")
	for _, item := range spineItems {
		fmt.Fprintf(&b, `    <itemref idref="%s"/>`+"\n", xmlEscapeAttr(item.ID))
	}
	b.WriteString("  </spine>\n")
	b.WriteString("</package>\n")
	return []byte(b.String())
}

func extForEpubAsset(filename, mediaType string) string {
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

func prepareEpubAsset(zipPath, mediaType string, data []byte, used map[string]bool) (string, string, []byte) {
	clean := path.Clean(strings.TrimPrefix(zipPath, "/"))
	if clean == "." || strings.HasPrefix(clean, "..") || !strings.HasPrefix(clean, "assets/") {
		clean = "assets/" + path.Base(clean)
	}
	ext := strings.ToLower(path.Ext(clean))
	mt := strings.ToLower(strings.TrimSpace(mediaType))
	if mt == "" {
		mt = mediaTypeFromExt(ext)
	}
	if ext == ".webp" || mt == "image/webp" {
		if img, err := webp.Decode(bytes.NewReader(data)); err == nil {
			var buf bytes.Buffer
			if err := png.Encode(&buf, img); err == nil {
				clean = strings.TrimSuffix(clean, ext) + ".png"
				return uniqueAssetHref(clean, used), "image/png", buf.Bytes()
			}
		}
	}
	return uniqueAssetHref(clean, used), mt, data
}

func uniqueAssetHref(candidate string, used map[string]bool) string {
	if !used[candidate] {
		used[candidate] = true
		return candidate
	}
	dir := path.Dir(candidate)
	ext := path.Ext(candidate)
	base := strings.TrimSuffix(path.Base(candidate), ext)
	for i := 2; ; i++ {
		next := path.Join(dir, fmt.Sprintf("%s-%d%s", base, i, ext))
		if !used[next] {
			used[next] = true
			return next
		}
	}
}

func mediaTypeFromExt(ext string) string {
	switch ext {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".svg":
		return "image/svg+xml"
	case ".webp":
		return "image/webp"
	default:
		return "application/octet-stream"
	}
}

func normalizeLang(locale string) string {
	s := strings.TrimSpace(locale)
	if s == "" {
		return "en"
	}
	return s
}

func buildBookIdentifier(bundle *transfer.ExportBundle) string {
	h := sha256.New()
	_, _ = h.Write([]byte(bundle.SpaceID + "|" + bundle.Locale + "|" + string(bundle.ContentMode)))
	for _, doc := range bundle.OrderedDocs {
		_, _ = h.Write([]byte("|" + doc.DocumentID))
	}
	sum := hex.EncodeToString(h.Sum(nil))[:16]
	spacePart := bundle.SpaceID
	if spacePart == "" {
		spacePart = "book"
	}
	return fmt.Sprintf("urn:docfabric:space:%s:%s", spacePart, sum)
}

func collectDirectBlockIDs(blocks []transfer.ResolvedBlock, set map[string]bool) {
	for _, blk := range blocks {
		if blk.ID != "" && isLabelledBlockType(blk.Type) && !set[blk.ID] {
			set[blk.ID] = true
		}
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
	case "heading", "paragraph", "blockquote", "codeBlock", "divider",
		"bulletList", "orderedList", "taskList", "image", "attachment",
		"table", "callout", "steps", "tabs", "details", "snippetRef",
		"documentRef", "apiRef", "embed", "mathBlock", "mermaidBlock", "drawingBlock":
		return true
	default:
		return false
	}
}

func writeStoredEntry(zw *zip.Writer, name string, data []byte) error {
	hdr := &zip.FileHeader{
		Name:     name,
		Method:   zip.Store,
		Modified: deterministicModTime,
	}
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func writeDeflatedEntry(zw *zip.Writer, name string, data []byte) error {
	clean := strings.TrimPrefix(path.Clean(name), "/")
	if clean == "" || clean == "." || strings.HasPrefix(clean, "..") {
		return fmt.Errorf("transfer/epub: unsafe zip entry path %q", name)
	}
	hdr := &zip.FileHeader{
		Name:     clean,
		Method:   zip.Deflate,
		Modified: deterministicModTime,
	}
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}
