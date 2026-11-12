package renderer

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/png"
	"math/rand"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/assetpreview"
)

func TestPreviewFitsByteBudgetForHighEntropyRaster(t *testing.T) {
	source := image.NewNRGBA(image.Rect(0, 0, 1200, 1200))
	random := rand.New(rand.NewSource(42))
	_, _ = random.Read(source.Pix)
	for i := 3; i < len(source.Pix); i += 4 {
		source.Pix[i] = 255
	}
	var input bytes.Buffer
	if err := png.Encode(&input, source); err != nil {
		t.Fatal(err)
	}
	result := render(input.Bytes(), "image/png")
	spec, _ := assetpreview.Spec("large")
	cfg, err := png.DecodeConfig(bytes.NewReader(result.Large))
	if err != nil || len(result.Large) > spec.Bytes || cfg.Width >= 1200 || cfg.Width != cfg.Height {
		t.Fatalf("large preview did not downscale into its byte budget: %+v, %d bytes, error %v", cfg, len(result.Large), err)
	}
	if result.Inspection.Width == nil || *result.Inspection.Width != 1200 {
		t.Fatalf("output downscaling changed original dimensions: %+v", result.Inspection)
	}
}

func TestExtendedWebPRejectsFrameLargerThanCanvas(t *testing.T) {
	frame, err := base64.StdEncoding.DecodeString("UklGRjgAAABXRUJQVlA4ICwAAABwAQCdASoBAAEAAgA0JaACdAFAAAD+7/3DBskU3I/+5wP/9sn//2yf+pAAAA==")
	if err != nil {
		t.Fatal(err)
	}
	header := []byte{'V', 'P', '8', 'X', 10, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 7, 0, 0}
	wrapped := append(bytes.Clone(frame[:12]), header...)
	wrapped = append(wrapped, frame[12:]...)
	binary.LittleEndian.PutUint32(wrapped[4:8], uint32(len(wrapped)-8))
	result := render(wrapped, "image/webp")
	if result.Inspection.ContentStatus != "corrupt" || result.Inspection.CanInsertImage || result.Large != nil {
		t.Fatalf("mismatched WebP frame passed inspection: %+v", result.Inspection)
	}
}

func TestSVGPreservesFractionalIntrinsicSizeAndNonzeroViewBox(t *testing.T) {
	input := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="80.5px" height="40.25px" viewBox="20 30 20 10"><rect x="20" y="30" width="20" height="10" fill="#d00040"/></svg>`)
	result := render(input, "image/svg+xml")
	if !result.Inspection.CanInsertImage || result.Inspection.Width == nil || *result.Inspection.Width != 80.5 ||
		result.Inspection.Height == nil || *result.Inspection.Height != 40.25 {
		t.Fatalf("SVG lost its intrinsic dimensions: %+v", result.Inspection)
	}
	preview, err := png.Decode(bytes.NewReader(result.Large))
	if err != nil {
		t.Fatal(err)
	}
	r, g, b, a := preview.At(40, 20).RGBA()
	if r != 0xd0d0 || g != 0 || b != 0x4040 || a != 0xffff {
		t.Fatalf("SVG viewBox origin shifted the preview off canvas: %x %x %x %x", r, g, b, a)
	}
}
