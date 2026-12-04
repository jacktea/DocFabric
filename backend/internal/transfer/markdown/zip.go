package markdown

import (
	"archive/zip"
	"bytes"
	"fmt"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

// ExportResult holds the serialized bytes and HTTP delivery metadata for a
// single-document or space-level Markdown export.
type ExportResult struct {
	Data      []byte
	MediaType string
	Filename  string
	IsZip     bool
}

var deterministicModTime = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// ExportSingleDocument serializes a single-document ExportBundle. When the
// document contains no embedded assets, raw UTF-8 Markdown (.md) is returned
// directly. When one or more assets are referenced, a deterministic .zip
// archive containing <name>.md and assets/* is produced.
func ExportSingleDocument(bundle *transfer.ExportBundle, opts Options) (*ExportResult, error) {
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}
	doc := bundle.OrderedDocs[0]
	md := RenderDocument(bundle, doc, opts)
	if len(doc.ReferencedAssets) == 0 && len(doc.ReferencedDrawings) == 0 {
		return &ExportResult{
			Data:      []byte(md),
			MediaType: "text/markdown; charset=utf-8",
			Filename:  doc.SanitizedName + ".md",
			IsZip:     false,
		}, nil
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	if err := writeZipFile(zw, doc.FilePath(".md"), []byte(md)); err != nil {
		return nil, err
	}
	for _, assetID := range bundle.AssetOrder {
		asset := bundle.Assets[assetID]
		if asset == nil {
			continue
		}
		if err := writeZipFile(zw, asset.ZipPath, asset.Data); err != nil {
			return nil, err
		}
	}
	for _, drKey := range bundle.DrawingOrder {
		dr := bundle.Drawings[drKey]
		if dr == nil || len(dr.SvgData) == 0 {
			continue
		}
		if err := writeZipFile(zw, dr.ZipSvgPath, dr.SvgData); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return &ExportResult{
		Data:      buf.Bytes(),
		MediaType: "application/zip",
		Filename:  doc.SanitizedName + ".zip",
		IsZip:     true,
	}, nil
}

// ExportSpaceZip serializes an entire pruned Space/subtree ExportBundle into a
// deterministic symmetric ZIP archive containing all visible documents,
// container-doc directories (<name>/<name>.md), deduplicated assets/, and
// paired drawing .svg + .drawing.json artifacts.
func ExportSpaceZip(bundle *transfer.ExportBundle, opts Options) (*ExportResult, error) {
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}
	spaceOpts := opts
	spaceOpts.IncludeDrawingMetadata = true

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	for _, doc := range bundle.OrderedDocs {
		md := RenderDocument(bundle, doc, spaceOpts)
		if err := writeZipFile(zw, doc.FilePath(".md"), []byte(md)); err != nil {
			return nil, err
		}
	}
	for _, assetID := range bundle.AssetOrder {
		asset := bundle.Assets[assetID]
		if asset == nil {
			continue
		}
		if err := writeZipFile(zw, asset.ZipPath, asset.Data); err != nil {
			return nil, err
		}
	}
	for _, drKey := range bundle.DrawingOrder {
		dr := bundle.Drawings[drKey]
		if dr == nil {
			continue
		}
		if len(dr.SvgData) > 0 {
			if err := writeZipFile(zw, dr.ZipSvgPath, dr.SvgData); err != nil {
				return nil, err
			}
		}
		if len(dr.SchemaData) > 0 {
			if err := writeZipFile(zw, dr.ZipSchemaPath(), dr.SchemaData); err != nil {
				return nil, err
			}
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}

	baseName, _ := transfer.SanitizeFilename(bundle.SpaceName, "space-export")
	return &ExportResult{
		Data:      buf.Bytes(),
		MediaType: "application/zip",
		Filename:  baseName + "-markdown.zip",
		IsZip:     true,
	}, nil
}

func writeZipFile(zw *zip.Writer, name string, data []byte) error {
	clean := strings.TrimPrefix(name, "/")
	if clean == "" || strings.Contains(clean, "..") {
		return fmt.Errorf("transfer/markdown: unsafe zip entry path %q", name)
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
