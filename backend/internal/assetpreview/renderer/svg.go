package renderer

import (
	"bytes"
	"encoding/xml"
	"errors"
	"image"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/assetpreview"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/srwiley/oksvg"
	"github.com/srwiley/rasterx"
)

const svgNamespace = "http://www.w3.org/2000/svg"
const maxSVGBytes = 512 << 10

var fixedPixels = regexp.MustCompile(`^[+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?(?:px)?$`)
var localURL = regexp.MustCompile(`(?i)url\(\s*#[a-z0-9_.:-]+\s*\)`)
var localFragment = regexp.MustCompile(`^#[a-zA-Z0-9_.:-]+$`)

type svgSource struct {
	recognized    bool
	status        coreapi.AssetImageInspectionContentStatus
	unsupported   bool
	width, height float64
	viewBox       [4]float64
	normalized    bytes.Buffer
}

func svgPreview(data []byte, declared string) (assetpreview.Result, bool) {
	source := inspectSVG(data)
	if !source.recognized {
		return assetpreview.Result{}, false
	}
	result := assetpreview.Result{Inspection: inspection("vector", source.status, "image/svg+xml")}
	if source.width > 0 && source.height > 0 {
		result.Inspection.Width, result.Inspection.Height = &source.width, &source.height
	}
	if source.status != "verified" || markMismatch(&result.Inspection, declared) {
		return result, true
	}
	result.Inspection.CanInsertImage = true
	if source.unsupported {
		result.Issue = "unsupportedSvg"
		return result, true
	}
	icon, err := oksvg.ReadIconStream(bytes.NewReader(source.normalized.Bytes()), oksvg.StrictErrorMode)
	if err != nil {
		result.Issue = "unsupportedSvg"
		return result, true
	}
	w, h := source.width, source.height
	if w <= 0 || h <= 0 {
		w, h = source.viewBox[2], source.viewBox[3]
	}
	return encodePreviews(result, w, h, func(w, h int) image.Image {
		dst := image.NewNRGBA(image.Rect(0, 0, w, h))
		ratio := min(float64(w)/icon.ViewBox.W, float64(h)/icon.ViewBox.H)
		dw, dh := ratio*icon.ViewBox.W, ratio*icon.ViewBox.H
		icon.Transform = rasterx.Matrix2D{
			A: ratio, D: ratio,
			E: (float64(w)-dw)/2 - icon.ViewBox.X*ratio,
			F: (float64(h)-dh)/2 - icon.ViewBox.Y*ratio,
		}
		scanner := rasterx.NewScannerGV(w, h, dst, dst.Bounds())
		icon.Draw(rasterx.NewDasher(w, h, scanner), 1)
		return dst
	}), true
}

func inspectSVG(data []byte) svgSource {
	source := svgSource{status: "verified"}
	data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
	if !bytes.HasPrefix(bytes.TrimSpace(data), []byte("<")) {
		return source
	}
	decoder := xml.NewDecoder(bytes.NewReader(data))
	encoder := xml.NewEncoder(&source.normalized)
	depth, tokens := 0, 0
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			source.status = "corrupt"
			return source
		}
		tokens++
		if source.recognized && (tokens > 16_000 || depth > 64 || len(data) > maxSVGBytes) {
			source.status = "budgetExceeded"
			return source
		}
		switch t := token.(type) {
		case xml.Directive:
			source.status = "unsafe"
		case xml.ProcInst:
			if t.Target != "xml" || tokens != 1 {
				source.status = "unsafe"
			}
		case xml.StartElement:
			if depth == 0 {
				if source.recognized || t.Name.Local != "svg" || (t.Name.Space != "" && t.Name.Space != svgNamespace) {
					source.status = "corrupt"
					return source
				}
				source.recognized = true
				source.readViewport(t.Attr)
				if len(data) > maxSVGBytes {
					source.status = "budgetExceeded"
					return source
				}
			}
			element := source.safeElement(t, depth == 0)
			depth++
			if source.status == "verified" && !source.unsupported {
				_ = encoder.EncodeToken(element)
			}
		case xml.EndElement:
			depth--
			if source.status == "verified" && !source.unsupported {
				_ = encoder.EncodeToken(xml.EndElement{Name: xml.Name{Local: t.Name.Local}})
			}
		case xml.CharData:
			if depth == 0 && len(bytes.TrimSpace(t)) != 0 {
				source.status = "corrupt"
				return source
			}
			if depth > 0 && source.status == "verified" && !source.unsupported {
				_ = encoder.EncodeToken(t)
			}
		}
	}
	_ = encoder.Flush()
	return source
}

func (s *svgSource) safeElement(element xml.StartElement, root bool) xml.StartElement {
	name := element.Name.Local
	switch strings.ToLower(name) {
	case "script", "foreignobject", "style", "animate", "animatetransform", "animatemotion", "set", "discard":
		s.status = "unsafe"
	}
	switch name {
	case "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "defs", "linearGradient", "radialGradient", "stop", "title", "desc":
	case "svg":
		s.unsupported = s.unsupported || !root
	default:
		s.unsupported = true
	}
	if element.Name.Space != "" && element.Name.Space != svgNamespace {
		s.unsupported = true
	}
	clean := xml.StartElement{Name: xml.Name{Local: name}}
	for _, attr := range element.Attr {
		if attr.Name.Space == "xmlns" || attr.Name.Local == "xmlns" {
			continue
		}
		key, value := strings.ToLower(attr.Name.Local), strings.TrimSpace(attr.Value)
		if strings.HasPrefix(key, "on") || key == "base" || key == "src" ||
			(key == "href" && !localFragment.MatchString(value)) ||
			strings.ContainsAny(value, "\\@") ||
			strings.Contains(strings.ToLower(localURL.ReplaceAllString(value, "")), "url(") {
			s.status = "unsafe"
		}
		if key == "href" || (key == "preserveaspectratio" && value != "xMidYMid meet" && value != "xMidYMid") {
			s.unsupported = true
		}
		if root && (key == "width" || key == "height" || key == "viewbox") {
			continue
		}
		if len(value) > 128<<10 {
			s.unsupported = true
		}
		clean.Attr = append(clean.Attr, xml.Attr{Name: xml.Name{Local: attr.Name.Local}, Value: value})
	}
	if root {
		values := make([]string, 4)
		for i, value := range s.viewBox {
			values[i] = strconv.FormatFloat(value, 'f', -1, 64)
		}
		clean.Attr = append(clean.Attr, xml.Attr{Name: xml.Name{Local: "viewBox"}, Value: strings.Join(values, " ")})
	}
	return clean
}

func (s *svgSource) readViewport(attrs []xml.Attr) {
	var viewBox string
	for _, attr := range attrs {
		if attr.Name.Space != "" {
			continue
		}
		switch attr.Name.Local {
		case "width":
			s.width = svgPixels(attr.Value)
		case "height":
			s.height = svgPixels(attr.Value)
		case "viewBox":
			viewBox = attr.Value
		}
	}
	if viewBox == "" {
		s.viewBox = [4]float64{0, 0, 300, 150}
		if s.width > 0 && s.height > 0 {
			s.viewBox[2], s.viewBox[3] = s.width, s.height
		}
		return
	}
	fields := strings.Fields(strings.ReplaceAll(viewBox, ",", " "))
	if len(fields) != 4 {
		s.unsupported = true
		return
	}
	for i, field := range fields {
		value, err := strconv.ParseFloat(field, 64)
		if err != nil || math.IsNaN(value) || math.Abs(value) > math.MaxInt32 || (i >= 2 && value < 0.000001) {
			s.unsupported = true
			return
		}
		s.viewBox[i] = value
	}
}

func svgPixels(value string) float64 {
	value = strings.TrimSpace(value)
	if !fixedPixels.MatchString(value) {
		return 0
	}
	n, _ := strconv.ParseFloat(strings.TrimSuffix(value, "px"), 64)
	if n < 0.000001 || n > math.MaxInt32 {
		return 0
	}
	return n
}
