package docx

import (
	"archive/zip"
	"bytes"
	"fmt"
	"image"
	"image/png"
	"io"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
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
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return nil, transfer.ErrEmptyScope
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	for _, doc := range bundle.OrderedDocs {
		docxBytes, err := RenderDocument(bundle, doc, opts)
		if err != nil {
			return nil, err
		}
		entryPath := strings.TrimPrefix(doc.FilePath(".docx"), "/")
		if entryPath == "" || strings.Contains(entryPath, "..") {
			return nil, fmt.Errorf("transfer/docx: unsafe zip entry path %q", entryPath)
		}
		if err := writeZipEntry(zw, entryPath, docxBytes); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}

	baseName, _ := transfer.SanitizeFilename(bundle.SpaceName, "space-export")
	return &ExportResult{
		Data:      buf.Bytes(),
		MediaType: "application/zip",
		Filename:  baseName + "-docx.zip",
		IsZip:     true,
	}, nil
}

func encodePNG(w io.Writer, img image.Image) error {
	return png.Encode(w, img)
}
