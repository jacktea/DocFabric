package core

import (
	"bytes"
	"encoding/xml"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"strings"

	_ "golang.org/x/image/webp"
)

// adminMediaValidation is the optional strict CreateAsset/ReplaceAsset mode
// used by the console (P2-T040). It confirms the decoded bytes are one of the
// five management media types, match the declared media type and can be
// decoded or parsed, before any object is written. Omitting the field keeps
// the legacy generic upload contract, so older clients are unchanged.
const adminMediaValidation = "adminMedia"

// adminMediaTypes is the console allowlist. PNG, JPEG, WebP, SVG and PDF are
// the documented 8 MiB management upload capabilities. Existing other media
// types remain readable and downloadable; they are simply not new uploads in
// this strict mode.
var adminMediaTypes = map[string]bool{
	"image/png":       true,
	"image/jpeg":      true,
	"image/webp":      true,
	"image/svg+xml":   true,
	"application/pdf": true,
}

// Large raster sources are accepted by the generic contract; strict mode only
// declines to fully decode an impractically large canvas. The P2-T037 Worker
// still records budgetExceeded for such a version instead of generating a
// preview.
const (
	adminMediaMaxSide   = 8192
	adminMediaMaxPixels = 16_000_000
)

// validateAdminMedia returns a 422 problem naming the first content issue.
func validateAdminMedia(data []byte, declared string) *projectResponse {
	if !adminMediaTypes[declared] {
		return mediaValidationProblem("/mediaType", "unsupported_media_type")
	}
	detected, svgOK := detectAdminMedia(data)
	if detected == "" {
		// Declared type is allowed but the bytes are not any recognized
		// management format. An SVG that fails to parse is corrupt rather
		// than unsupported.
		if declared == "image/svg+xml" {
			return mediaValidationProblem("/content", "content_corrupt")
		}
		return mediaValidationProblem("/content", "unsupported_media_type")
	}
	if detected != declared {
		return mediaValidationProblem("/content", "media_type_mismatch")
	}
	if !decodesAdminMedia(data, declared, svgOK) {
		return mediaValidationProblem("/content", "content_corrupt")
	}
	return nil
}

// detectAdminMedia returns the detected media type, or "" when the bytes are
// not PNG/JPEG/WebP/SVG/PDF. SVG is recognized by a well-formed XML document
// whose root element is <svg>; sniffing only the opening tag would accept
// arbitrary HTML or XML fragments.
func detectAdminMedia(data []byte) (string, bool) {
	if svgDetected(data) {
		return "image/svg+xml", true
	}
	detected := strings.SplitN(http.DetectContentType(data), ";", 2)[0]
	if !adminMediaTypes[detected] {
		return "", false
	}
	return detected, false
}

// svgDetected parses the complete XML stream. A truncated or malformed SVG is
// not a valid management upload, and the root must be <svg> in any namespace.
func svgDetected(data []byte) bool {
	body := bytes.TrimSpace(data)
	body = bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))
	if !bytes.HasPrefix(body, []byte("<")) {
		return false
	}
	decoder := xml.NewDecoder(bytes.NewReader(body))
	seenRoot := false
	depth := 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return seenRoot && depth == 0
		}
		if err != nil {
			return false
		}
		switch value := token.(type) {
		case xml.StartElement:
			if depth == 0 {
				if seenRoot || value.Name.Local != "svg" {
					return false
				}
				seenRoot = true
			}
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if depth == 0 && len(bytes.Trim(value, " \t\r\n")) > 0 {
				return false
			}
		case xml.Directive:
			if seenRoot {
				return false
			}
		case xml.ProcInst:
			if seenRoot && strings.EqualFold(value.Target, "xml") {
				return false
			}
		}
	}
}

// decodesAdminMedia validates the payload beyond its magic bytes. Raster
// sources must expose positive dimensions and fully decode when their canvas
// is within the bounded budget. PDF requires the same header/end-marker
// recognition used by the P2-T037 renderer. SVG was fully parsed above.
func decodesAdminMedia(data []byte, declared string, svgOK bool) bool {
	if svgOK {
		return true
	}
	if declared == "application/pdf" {
		trimmed := bytes.TrimSpace(data)
		return bytes.HasPrefix(data, []byte("%PDF-")) &&
			bytes.HasSuffix(trimmed, []byte("%%EOF"))
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return false
	}
	if config.Width > adminMediaMaxSide || config.Height > adminMediaMaxSide ||
		int64(config.Width)*int64(config.Height) > adminMediaMaxPixels {
		// Header is valid; the Worker records budgetExceeded for previews.
		return true
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return false
	}
	return decoded.Bounds().Dx() == config.Width &&
		decoded.Bounds().Dy() == config.Height
}

func mediaValidationProblem(pointer, code string) *projectResponse {
	p := problem("VALIDATION_FAILED")
	p.body.(map[string]any)["errors"] = []map[string]string{
		{"pointer": pointer, "code": code},
	}
	return p
}
