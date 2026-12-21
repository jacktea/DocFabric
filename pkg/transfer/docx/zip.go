package docx

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"io"
	"strings"

	"github.com/jacktea/DocFabric/pkg/transfer"
)

const MediaTypeDOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

// ExportResult holds the serialized bytes and HTTP delivery metadata for a
// single-document .docx or space-level .zip export.
type ExportResult struct {
	Data      []byte
	MediaType string
	Filename  string
	IsZip     bool
}

// ExportDocument builds a single-document ExportBundle and serializes it into a .docx file.
func ExportDocument(ctx context.Context, doc *transfer.DocumentContent, resolver transfer.Resolver, opts Options) (*ExportResult, error) {
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, doc, resolver)
	if err != nil {
		return nil, err
	}
	return ExportSingleDocument(bundle, opts)
}

// ExportSingleDocument serializes a single-document ExportBundle into a .docx file.
func ExportSingleDocument(bundle *transfer.ExportBundle, opts Options) (*ExportResult, error) {
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}
	doc := bundle.OrderedDocs[0]
	data, err := RenderDocument(bundle, doc, opts)
	if err != nil {
		return nil, err
	}
	return &ExportResult{
		Data:      data,
		MediaType: MediaTypeDOCX,
		Filename:  doc.SanitizedName + ".docx",
		IsZip:     false,
	}, nil
}

// ExportSpaceZip serializes an entire pruned Space/subtree ExportBundle into a
// symmetric ZIP archive where every visible document becomes a .docx file at
// its canonical tree path (including <name>/<name>.docx for container docs).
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

// ExportSpaceZipToWriter streams a Space/subtree Word ZIP archive directly into
// dst, loading lazy embedded images one document at a time.
func ExportSpaceZipToWriter(_ context.Context, dst io.Writer, bundle *transfer.ExportBundle, opts Options) (string, string, error) {
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return "", "", transfer.ErrEmptyScope
	}
	zw := zip.NewWriter(dst)

	totalDocs := len(bundle.OrderedDocs)
	for idx, doc := range bundle.OrderedDocs {
		docxBytes, err := RenderDocument(bundle, doc, opts)
		if err != nil {
			_ = zw.Close()
			return "", "", err
		}
		entryPath := strings.TrimPrefix(doc.FilePath(".docx"), "/")
		if entryPath == "" || strings.Contains(entryPath, "..") {
			_ = zw.Close()
			return "", "", fmt.Errorf("transfer/docx: unsafe zip entry path %q", entryPath)
		}
		if err := writeZipEntry(zw, entryPath, docxBytes); err != nil {
			_ = zw.Close()
			return "", "", err
		}
		if opts.OnProgress != nil {
			opts.OnProgress(idx+1, totalDocs)
		}
	}
	if err := zw.Close(); err != nil {
		return "", "", err
	}

	baseName, _ := transfer.SanitizeFilename(bundle.SpaceName, "space-export")
	return "application/zip", baseName + "-docx.zip", nil
}

func encodePNG(w io.Writer, img image.Image) error {
	return png.Encode(w, img)
}
