// Package renderer inspects source images and rasterizes supported previews
// in an isolated child of the Worker binary.
package renderer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"math"
	"net/http"
	"os/exec"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/assetpreview"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const renderArgument = "render-asset-preview"
const renderTimeout = 5 * time.Second

const (
	maxRasterSide   = 8192
	maxRasterPixels = 16_000_000
)

// Subprocess passes only the source bytes and its declared MIME. The child
// has no database/object credentials or resource loader. Its output is capped
// independently of the caps enforced by the encoders.
func Subprocess(executable string) assetpreview.Renderer {
	return func(ctx context.Context, data []byte, declared string) (assetpreview.Result, error) {
		ctx, cancel := context.WithTimeout(ctx, renderTimeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, executable, renderArgument, declared)
		cmd.Env = []string{"GOMEMLIMIT=224MiB", "GOMAXPROCS=1"}
		cmd.Stdin = bytes.NewReader(data)
		out := limitedBuffer{limit: 4 << 20}
		cmd.Stdout = &out
		stderr := truncatingBuffer{limit: 8 << 10}
		cmd.Stderr = &stderr
		cmd.WaitDelay = time.Second
		if err := cmd.Run(); err != nil {
			return assetpreview.Result{}, fmt.Errorf("preview renderer: %w: %s", err, strings.TrimSpace(stderr.String()))
		}
		var result assetpreview.Result
		err := json.Unmarshal(out.Bytes(), &result)
		return result, err
	}
}

// Child runs before the Worker initializes its normal runtime.
func Child(args []string, input io.Reader, output io.Writer) (bool, error) {
	if len(args) == 0 || args[0] != renderArgument {
		return false, nil
	}
	if len(args) != 2 {
		return true, errors.New("preview renderer requires a declared media type")
	}
	data, err := io.ReadAll(io.LimitReader(input, assetpreview.MaxSourceBytes+1))
	if err != nil {
		return true, err
	}
	if len(data) > assetpreview.MaxSourceBytes {
		return true, errors.New("preview renderer input exceeds byte budget")
	}
	return true, json.NewEncoder(output).Encode(render(data, args[1]))
}

func render(data []byte, declared string) assetpreview.Result {
	var result assetpreview.Result
	detected := strings.SplitN(http.DetectContentType(data), ";", 2)[0]
	switch detected {
	case "image/png", "image/jpeg", "image/webp":
		return rasterPreview(data, declared, detected)
	case "application/pdf":
		result.Inspection = inspection("pdf", "verified", detected)
		if !bytes.HasPrefix(data, []byte("%PDF-")) || !bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF")) {
			result.Inspection.ContentStatus = "corrupt"
		}
	default:
		if svg, recognized := svgPreview(data, declared); recognized {
			return svg
		}
		switch {
		case detected == "application/octet-stream", detected == "text/plain" && declared != detected:
			result.Inspection = inspection("unknown", "unrecognized", "")
		default:
			result.Inspection = inspection("other", "unsupported", detected)
		}
	}
	markMismatch(&result.Inspection, declared)
	return result
}

func inspection(kind coreapi.AssetImageInspectionKind, status coreapi.AssetImageInspectionContentStatus, detected string) coreapi.AssetImageInspection {
	in := coreapi.AssetImageInspection{Kind: kind, ContentStatus: status}
	if detected != "" {
		in.DetectedMediaType = &detected
	}
	return in
}

func markMismatch(in *coreapi.AssetImageInspection, declared string) bool {
	if in.DetectedMediaType == nil || *in.DetectedMediaType == declared || in.ContentStatus == "corrupt" || in.ContentStatus == "unsafe" {
		return false
	}
	in.ContentStatus = "mimeMismatch"
	return true
}

func rasterPreview(data []byte, declared, detected string) assetpreview.Result {
	result := assetpreview.Result{Inspection: inspection("raster", "corrupt", detected)}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return result
	}
	width, height := float64(cfg.Width), float64(cfg.Height)
	result.Inspection.Width, result.Inspection.Height = &width, &height
	if cfg.Width > maxRasterSide || cfg.Height > maxRasterSide || cfg.Width*cfg.Height > maxRasterPixels {
		result.Inspection.ContentStatus = "budgetExceeded"
		return result
	}
	if detected == "image/webp" {
		animated, err := checkWebPFrame(data, cfg.Width, cfg.Height)
		if err != nil {
			return result
		}
		if animated {
			result.Inspection.ContentStatus = "unsupported"
			markMismatch(&result.Inspection, declared)
			return result
		}
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil || src.Bounds().Dx() != cfg.Width || src.Bounds().Dy() != cfg.Height {
		return result
	}
	result.Inspection.ContentStatus = "verified"
	if markMismatch(&result.Inspection, declared) {
		return result
	}
	result.Inspection.CanInsertImage = true
	return encodePreviews(result, float64(cfg.Width), float64(cfg.Height), func(w, h int) image.Image {
		dst := image.NewNRGBA(image.Rect(0, 0, w, h))
		draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
		return dst
	})
}

func encodePreviews(result assetpreview.Result, width, height float64, rasterize func(int, int) image.Image) assetpreview.Result {
	var err error
	result.Thumbnail, err = encodePreview("thumbnail", width, height, rasterize)
	if err == nil {
		result.Large, err = encodePreview("large", width, height, rasterize)
	}
	if err != nil {
		result.Thumbnail, result.Large = nil, nil
		result.Issue = "budgetExceeded"
	}
	return result
}

func encodePreview(variant coreapi.AssetPreviewVariant, width, height float64, rasterize func(int, int) image.Image) ([]byte, error) {
	spec, _ := assetpreview.Spec(variant)
	scale := min(1, float64(spec.Side)/max(width, height))
	for range 8 {
		w, h := max(1, int(math.Round(width*scale))), max(1, int(math.Round(height*scale)))
		buf := limitedBuffer{limit: spec.Bytes}
		err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, rasterize(w, h))
		if err == nil {
			return buf.Bytes(), nil
		}
		if !errors.Is(err, errOutputLimit) {
			return nil, err
		}
		scale *= 0.7
	}
	return nil, errOutputLimit
}

var errOutputLimit = errors.New("preview output exceeds byte budget")

type limitedBuffer struct {
	buffer bytes.Buffer
	limit  int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.buffer.Len() {
		return 0, errOutputLimit
	}
	return b.buffer.Write(p)
}

func (b *limitedBuffer) Bytes() []byte { return b.buffer.Bytes() }

// truncatingBuffer captures subprocess stderr up to a fixed budget. Writes
// never fail, so a noisy child is never killed by a full pipe.
type truncatingBuffer struct {
	buffer    bytes.Buffer
	limit     int
	truncated bool
}

func (b *truncatingBuffer) Write(p []byte) (int, error) {
	remaining := b.limit - b.buffer.Len()
	if remaining <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if len(p) > remaining {
		_, _ = b.buffer.Write(p[:remaining])
		b.truncated = true
		return len(p), nil
	}
	_, _ = b.buffer.Write(p)
	return len(p), nil
}

func (b *truncatingBuffer) String() string {
	out := b.buffer.String()
	if b.truncated {
		out += "\n[stderr truncated]"
	}
	return out
}
