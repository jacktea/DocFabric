package transfer

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	MaxDrawingSchemaBytes        = 4 << 20
	MaxDrawingSvgBytes           = 4 << 20
	MaxDrawingPngBytes           = 8 << 20
	MaxDrawingTitleRunes         = 200
	MaxDrawingDimensionPx        = 16384
	MaxDrawingExtractedTextRunes = 32768
)

var (
	ErrDrawingSchemaInvalid = errors.New("transfer: invalid drawing ViewSchema")
	ErrDrawingSVGUnsafe     = errors.New("transfer: unsafe or malformed drawing SVG")
)

// DrawingKey returns the canonical map key "<drawingId>#<version>" used to
// deduplicate drawing revisions within an ExportBundle.
func DrawingKey(drawingID string, version int64) string {
	return drawingID + "#" + strconv.FormatInt(version, 10)
}

// DrawingZipSvgPath returns the canonical relative ZIP path for a drawing
// revision SVG: "assets/drawings/<drawingId>-v<version>.svg".
func DrawingZipSvgPath(drawingID string, version int64) string {
	safeID := drawingID
	if !IsValidKDocID(safeID) {
		safeID, _ = SanitizeFilename(drawingID, "drawing")
	}
	return path.Join("assets", "drawings", fmt.Sprintf("%s-v%d.svg", safeID, version))
}

// DrawingZipSchemaPath returns the canonical relative ZIP path for a drawing
// revision ViewSchema JSON: "assets/drawings/<drawingId>-v<version>.drawing.json".
func DrawingZipSchemaPath(drawingID string, version int64) string {
	svgPath := DrawingZipSvgPath(drawingID, version)
	return strings.TrimSuffix(svgPath, ".svg") + ".drawing.json"
}

// EffectiveDrawingTitle resolves the display caption for a drawingBlock: block
// attrs.title takes precedence, falling back to the persisted drawing title.
func EffectiveDrawingTitle(blk ResolvedBlock) string {
	if raw, present := blk.Attrs["title"]; present && raw != nil {
		if t, ok := raw.(string); ok && strings.TrimSpace(t) != "" {
			return strings.TrimSpace(t)
		}
	}
	if blk.Drawing != nil && strings.TrimSpace(blk.Drawing.Title) != "" {
		return strings.TrimSpace(blk.Drawing.Title)
	}
	return ""
}

// ValidateDrawingSchema validates a ViewSchema v1 JSON payload (requiring a
// single JSON object with schemaVersion=1, elements[], and edges[]).
func ValidateDrawingSchema(raw string) (map[string]any, error) {
	if len(raw) == 0 || len(raw) > MaxDrawingSchemaBytes {
		return nil, ErrDrawingSchemaInvalid
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return nil, ErrDrawingSchemaInvalid
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return nil, ErrDrawingSchemaInvalid
	}
	obj, ok := parsed.(map[string]any)
	if !ok || obj == nil {
		return nil, ErrDrawingSchemaInvalid
	}
	versionNum, ok := obj["schemaVersion"].(json.Number)
	if !ok {
		return nil, ErrDrawingSchemaInvalid
	}
	version, err := versionNum.Int64()
	if err != nil || version != 1 {
		return nil, ErrDrawingSchemaInvalid
	}
	if _, ok := obj["elements"].([]any); !ok {
		return nil, ErrDrawingSchemaInvalid
	}
	if _, ok := obj["edges"].([]any); !ok {
		return nil, ErrDrawingSchemaInvalid
	}
	return obj, nil
}

// IsWellFormedSVG parses the complete XML stream and verifies the root element
// is <svg> with balanced open/close tags and no trailing garbage.
func IsWellFormedSVG(data []byte) bool {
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

func stripASCIIWhitespaceAndControl(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c <= 0x20 || c == 0x7f {
			continue
		}
		b.WriteByte(c)
	}
	return b.String()
}

func containsDangerousURI(compactLower string) bool {
	return strings.Contains(compactLower, "javascript:") ||
		strings.Contains(compactLower, "vbscript:") ||
		strings.Contains(compactLower, "data:text/html")
}

func containsExternalHTTP(compactLower string) bool {
	return strings.Contains(compactLower, "http://") ||
		strings.Contains(compactLower, "https://")
}

func containsCSSImport(raw string) bool {
	lower := strings.ToLower(raw)
	if strings.Contains(lower, "@import") {
		return true
	}
	compact := stripASCIIWhitespaceAndControl(lower)
	return strings.Contains(compact, "@import")
}

func isEventHandlerAttr(name string) bool {
	return name == "on" || (len(name) > 2 && strings.HasPrefix(name, "on") && name[2] >= 'a' && name[2] <= 'z')
}

// ValidateDrawingSVG enforces complete XML root <svg> validation and blocks
// XSS vectors, event handlers, dangerous URIs, external http(s):// references,
// <foreignObject>, and CSS @import.
func ValidateDrawingSVG(data []byte) error {
	if len(data) == 0 || len(data) > MaxDrawingSvgBytes {
		return ErrDrawingSVGUnsafe
	}
	if !IsWellFormedSVG(data) {
		return ErrDrawingSVGUnsafe
	}
	body := bytes.TrimSpace(data)
	body = bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))
	decoder := xml.NewDecoder(bytes.NewReader(body))
	styleDepth := 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return ErrDrawingSVGUnsafe
		}
		switch tok := token.(type) {
		case xml.StartElement:
			local := strings.ToLower(tok.Name.Local)
			if local == "script" || local == "foreignobject" {
				return ErrDrawingSVGUnsafe
			}
			if local == "style" {
				styleDepth++
			}
			for _, attr := range tok.Attr {
				attrName := strings.ToLower(attr.Name.Local)
				attrSpace := strings.ToLower(attr.Name.Space)
				if isEventHandlerAttr(attrName) {
					return ErrDrawingSVGUnsafe
				}
				compact := stripASCIIWhitespaceAndControl(strings.ToLower(attr.Value))
				if containsDangerousURI(compact) {
					return ErrDrawingSVGUnsafe
				}
				isXMLNS := attrName == "xmlns" || attrSpace == "xmlns"
				if !isXMLNS && containsExternalHTTP(compact) {
					return ErrDrawingSVGUnsafe
				}
				if attrName == "style" && containsCSSImport(attr.Value) {
					return ErrDrawingSVGUnsafe
				}
			}
		case xml.EndElement:
			if strings.EqualFold(tok.Name.Local, "style") && styleDepth > 0 {
				styleDepth--
			}
		case xml.CharData:
			raw := string(tok)
			compact := stripASCIIWhitespaceAndControl(strings.ToLower(raw))
			if containsDangerousURI(compact) {
				return ErrDrawingSVGUnsafe
			}
			if styleDepth > 0 && (containsCSSImport(raw) || containsExternalHTTP(compact)) {
				return ErrDrawingSVGUnsafe
			}
		case xml.ProcInst:
			if !strings.EqualFold(tok.Target, "xml") {
				compact := stripASCIIWhitespaceAndControl(strings.ToLower(string(tok.Inst)))
				if containsDangerousURI(compact) || containsExternalHTTP(compact) || containsCSSImport(string(tok.Inst)) {
					return ErrDrawingSVGUnsafe
				}
			}
		case xml.Directive:
			compact := stripASCIIWhitespaceAndControl(strings.ToLower(string(tok)))
			if containsExternalHTTP(compact) || strings.Contains(compact, "<!entity") {
				return ErrDrawingSVGUnsafe
			}
		}
	}
}

// ExtractSVGDimensions extracts positive pixel dimensions from the root <svg>
// width/height attributes or viewBox, falling back to 800x600 when absent.
func ExtractSVGDimensions(data []byte) (int, int) {
	body := bytes.TrimSpace(data)
	body = bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))
	decoder := xml.NewDecoder(bytes.NewReader(body))
	for {
		token, err := decoder.Token()
		if err != nil {
			break
		}
		se, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		if se.Name.Local != "svg" {
			break
		}
		var w, h int
		var vbW, vbH int
		for _, attr := range se.Attr {
			switch strings.ToLower(attr.Name.Local) {
			case "width":
				w = parseSVGDimPx(attr.Value)
			case "height":
				h = parseSVGDimPx(attr.Value)
			case "viewbox":
				parts := strings.Fields(strings.ReplaceAll(attr.Value, ",", " "))
				if len(parts) == 4 {
					vbW = parseSVGDimPx(parts[2])
					vbH = parseSVGDimPx(parts[3])
				}
			}
		}
		if w <= 0 {
			w = vbW
		}
		if h <= 0 {
			h = vbH
		}
		if w <= 0 {
			w = 800
		}
		if h <= 0 {
			h = 600
		}
		if w > MaxDrawingDimensionPx {
			w = MaxDrawingDimensionPx
		}
		if h > MaxDrawingDimensionPx {
			h = MaxDrawingDimensionPx
		}
		return w, h
	}
	return 800, 600
}

func parseSVGDimPx(raw string) int {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" || strings.HasSuffix(s, "%") {
		return 0
	}
	s = strings.TrimSuffix(s, "px")
	f, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || f <= 0 {
		return 0
	}
	v := int(f + 0.5)
	if v < 1 {
		return 1
	}
	return v
}

func extractTextValueDepth(val any, depth int) string {
	if depth > 4 {
		return ""
	}
	switch typed := val.(type) {
	case string:
		return typed
	case map[string]any:
		for _, key := range []string{"value", "text", "label", "content", "title"} {
			if raw, ok := typed[key]; ok {
				if s := extractTextValueDepth(raw, depth+1); strings.TrimSpace(s) != "" {
					return s
				}
			}
		}
	}
	return ""
}

// ExtractDrawingText extracts deduplicated, space-normalized readable labels
// from a ViewSchema v1 object up to MaxDrawingExtractedTextRunes.
func ExtractDrawingText(schema map[string]any) string {
	if schema == nil {
		return ""
	}
	seen := map[string]bool{}
	tokens := []string{}
	add := func(raw any) {
		text := strings.Join(strings.Fields(extractTextValueDepth(raw, 0)), " ")
		if text == "" || seen[text] {
			return
		}
		seen[text] = true
		tokens = append(tokens, text)
	}
	if elements, ok := schema["elements"].([]any); ok {
		for _, item := range elements {
			el, ok := item.(map[string]any)
			if !ok {
				continue
			}
			add(el["text"])
			add(el["label"])
			add(el["title"])
			if table, ok := el["table"].(map[string]any); ok {
				if cells, ok := table["cells"].([]any); ok {
					for _, cellItem := range cells {
						if cell, ok := cellItem.(map[string]any); ok {
							add(cell["text"])
							add(cell["label"])
						}
					}
				}
			}
		}
	}
	if edges, ok := schema["edges"].([]any); ok {
		for _, item := range edges {
			edge, ok := item.(map[string]any)
			if !ok {
				continue
			}
			add(edge["text"])
			add(edge["label"])
			if labels, ok := edge["labels"].([]any); ok {
				for _, labelItem := range labels {
					add(labelItem)
				}
			}
		}
	}
	joined := strings.Join(tokens, " ")
	if utf8.RuneCountInString(joined) <= MaxDrawingExtractedTextRunes {
		return joined
	}
	runes := []rune(joined)
	return string(runes[:MaxDrawingExtractedTextRunes])
}
