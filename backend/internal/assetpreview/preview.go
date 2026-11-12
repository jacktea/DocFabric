// Package assetpreview defines the bounded PNG protocol shared by the
// Worker and authorized Core reads.
package assetpreview

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image/png"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const MaxSourceBytes = 8 << 20

type Specification struct {
	Side  int
	Bytes int
}

func Spec(variant coreapi.AssetPreviewVariant) (Specification, bool) {
	switch variant {
	case "thumbnail":
		return Specification{320, 256 << 10}, true
	case "large":
		return Specification{1600, 2 << 20}, true
	default:
		return Specification{}, false
	}
}

func ObjectKey(source string, attempt int, variant coreapi.AssetPreviewVariant) string {
	return fmt.Sprintf("%s.preview-v1-%d-%s.png", source, attempt, variant)
}

type Receipt struct {
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	ByteSize int    `json:"byteSize"`
	SHA256   string `json:"sha256"`
}

func Digest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (r Receipt) Matches(data []byte, spec Specification) bool {
	if len(data) != r.ByteSize || len(data) > spec.Bytes || Digest(data) != r.SHA256 {
		return false
	}
	config, err := png.DecodeConfig(bytes.NewReader(data))
	return err == nil && config.Width == r.Width && config.Height == r.Height &&
		r.Width <= spec.Side && r.Height <= spec.Side
}

type Result struct {
	Inspection coreapi.AssetImageInspection
	Issue      coreapi.AssetPreviewIssue
	Thumbnail  []byte
	Large      []byte
}

type Renderer func(context.Context, []byte, string) (Result, error)
