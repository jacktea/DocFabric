package markdown

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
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
	var buf bytes.Buffer
	mediaType, filename, err := ExportSpaceZipToWriter(context.Background(), &buf, bundle, opts)
	if err != nil {
		return nil, err
	}
	return &ExportResult{
		Data:      buf.Bytes(),
		MediaType: mediaType,
		Filename:  filename,
		IsZip:     true,
	}, nil
}

// ExportSpaceZipToWriter streams a deterministic Space/subtree Markdown ZIP
// archive directly into dst, copying lazy Asset streams one entry at a time.
func ExportSpaceZipToWriter(ctx context.Context, dst io.Writer, bundle *transfer.ExportBundle, opts Options) (string, string, error) {
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return "", "", transfer.ErrEmptyScope
	}
	if ctx == nil {
		ctx = context.Background()
	}
	spaceOpts := opts
	spaceOpts.IncludeDrawingMetadata = true

	zw := zip.NewWriter(dst)

	totalDocs := len(bundle.OrderedDocs)
	for idx, doc := range bundle.OrderedDocs {
		md := RenderDocument(bundle, doc, spaceOpts)
		if err := writeZipFile(zw, doc.FilePath(".md"), []byte(md)); err != nil {
			_ = zw.Close()
			return "", "", err
		}
		if opts.OnProgress != nil {
			opts.OnProgress(idx+1, totalDocs)
		}
	}
	for _, assetID := range bundle.AssetOrder {
		asset := bundle.Assets[assetID]
		if asset == nil {
			continue
		}
		if err := writeZipAsset(ctx, zw, asset); err != nil {
			_ = zw.Close()
			return "", "", err
		}
	}
	for _, drKey := range bundle.DrawingOrder {
		dr := bundle.Drawings[drKey]
		if dr == nil {
			continue
		}
		if len(dr.SvgData) > 0 {
			if err := writeZipFile(zw, dr.ZipSvgPath, dr.SvgData); err != nil {
				_ = zw.Close()
				return "", "", err
			}
		}
		if len(dr.SchemaData) > 0 {
			if err := writeZipFile(zw, dr.ZipSchemaPath(), dr.SchemaData); err != nil {
				_ = zw.Close()
				return "", "", err
			}
		}
	}
	if err := zw.Close(); err != nil {
		return "", "", err
	}

	baseName, _ := transfer.SanitizeFilename(bundle.SpaceName, "space-export")
	return "application/zip", baseName + "-markdown.zip", nil
}

func sanitizeExportZipPath(name string) (string, error) {
	clean := strings.TrimPrefix(name, "/")
	if clean == "" || strings.Contains(clean, "..") {
		return "", fmt.Errorf("transfer/markdown: unsafe zip entry path %q", name)
	}
	return clean, nil
}

func writeZipAsset(ctx context.Context, zw *zip.Writer, asset *transfer.ExportAsset) error {
	clean, err := sanitizeExportZipPath(asset.ZipPath)
	if err != nil {
		return err
	}
	if len(asset.Data) == 0 && asset.OpenStream != nil {
		rc, streamErr := asset.OpenStream(ctx)
		if streamErr != nil {
			return streamErr
		}
		hdr := &zip.FileHeader{
			Name:     clean,
			Method:   zip.Deflate,
			Modified: deterministicModTime,
		}
		w, createErr := zw.CreateHeader(hdr)
		if createErr != nil {
			_ = rc.Close()
			return createErr
		}
		_, copyErr := io.Copy(w, rc)
		closeErr := rc.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	}
	return writeZipFile(zw, clean, asset.Data)
}

func writeZipFile(zw *zip.Writer, name string, data []byte) error {
	clean, err := sanitizeExportZipPath(name)
	if err != nil {
		return err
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
