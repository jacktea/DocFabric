package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	opDrawingCreate         = "drawing-create"
	opDrawingRevisionCreate = "drawing-revision-create"
	opDrawingRevisionGet    = "drawing-revision-get"
	opDrawingRevisionSvg    = "drawing-revision-svg"
	opDrawingRevisionSchema = "drawing-revision-schema"

	drawingEventType = "drawing.revision.v1"

	maxDrawingSchemaBytes        = 4 << 20
	maxDrawingSvgBytes           = 4 << 20
	maxDrawingPngBytes           = 8 << 20
	maxDrawingTitleRunes         = 200
	maxDrawingDimensionPx        = 16384
	maxDrawingExtractedTextRunes = 32768
)

var pngMagicHeader = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

// CreateProjectDrawing implements StrictServerInterface for creating a
// project-scoped drawing identity and its immutable version 1.
func (a *API) CreateProjectDrawing(ctx context.Context, r coreapi.CreateProjectDrawingRequestObject) (coreapi.CreateProjectDrawingResponseObject, error) {
	return a.projectOperation(ctx, opDrawingCreate, r.ProjectId, r)
}

// CreateDrawingRevision implements StrictServerInterface for appending an
// immutable drawing revision.
func (a *API) CreateDrawingRevision(ctx context.Context, r coreapi.CreateDrawingRevisionRequestObject) (coreapi.CreateDrawingRevisionResponseObject, error) {
	return a.projectOperation(ctx, opDrawingRevisionCreate, r.ProjectId, r)
}

// GetDrawingRevision implements StrictServerInterface for reading immutable
// drawing revision metadata.
func (a *API) GetDrawingRevision(ctx context.Context, r coreapi.GetDrawingRevisionRequestObject) (coreapi.GetDrawingRevisionResponseObject, error) {
	return a.projectOperation(ctx, opDrawingRevisionGet, r.ProjectId, r)
}

// GetDrawingRevisionSvg implements StrictServerInterface for streaming the
// sanitized SVG bytes of a drawing revision.
func (a *API) GetDrawingRevisionSvg(ctx context.Context, r coreapi.GetDrawingRevisionSvgRequestObject) (coreapi.GetDrawingRevisionSvgResponseObject, error) {
	return a.projectOperation(ctx, opDrawingRevisionSvg, r.ProjectId, r)
}

// GetDrawingRevisionSchema implements StrictServerInterface for reading the
// persisted ViewSchema JSON of a drawing revision.
func (a *API) GetDrawingRevisionSchema(ctx context.Context, r coreapi.GetDrawingRevisionSchemaRequestObject) (coreapi.GetDrawingRevisionSchemaResponseObject, error) {
	return a.projectOperation(ctx, opDrawingRevisionSchema, r.ProjectId, r)
}

type drawingRow struct {
	id             string
	projectID      string
	title          string
	currentVersion int
}

type drawingRevisionRecord struct {
	drawingID      string
	projectID      string
	version        int
	title          string
	schemaKey      string
	schemaSha256   string
	schemaByteSize int
	svgKey         string
	svgSha256      string
	svgByteSize    int
	hasPng         bool
	widthPx        int
	heightPx       int
	createdAt      time.Time
}

type drawingUploadInput struct {
	hasTitle      bool
	title         string
	schemaBytes   []byte
	schemaSha256  string
	svgBytes      []byte
	svgSha256     string
	hasPng        bool
	pngBytes      []byte
	pngSha256     string
	widthPx       int
	heightPx      int
	extractedText string
}

func sha256HexBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func drawingPayloadTooLargeProblem(part string, limitBytes int) *projectResponse {
	return &projectResponse{
		status: http.StatusRequestEntityTooLarge,
		body: map[string]any{
			"type":       "urn:docfabric:problem:drawing-payload-too-large",
			"title":      "Drawing payload too large",
			"status":     http.StatusRequestEntityTooLarge,
			"code":       "DRAWING_PAYLOAD_TOO_LARGE",
			"traceId":    newTraceID(),
			"part":       part,
			"limitBytes": limitBytes,
		},
	}
}

func validateDrawingInput(body map[string]json.RawMessage) (drawingUploadInput, *projectResponse) {
	var in drawingUploadInput
	allowed := map[string]bool{
		"title":      true,
		"schemaJson": true,
		"svgContent": true,
		"pngBase64":  true,
		"widthPx":    true,
		"heightPx":   true,
	}
	for k := range body {
		if !allowed[k] {
			return in, invalid("")
		}
	}
	if raw, ok := body["title"]; ok {
		if string(raw) == "null" || json.Unmarshal(raw, &in.title) != nil || utf8.RuneCountInString(in.title) > maxDrawingTitleRunes {
			return in, invalid("/title")
		}
		in.hasTitle = true
	}

	var schemaJSON string
	if raw, ok := body["schemaJson"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &schemaJSON) != nil || len(schemaJSON) == 0 {
		return in, invalid("/schemaJson")
	}
	if len(schemaJSON) > maxDrawingSchemaBytes {
		return in, drawingPayloadTooLargeProblem("schema_json", maxDrawingSchemaBytes)
	}
	schemaObj, reject := validateDrawingSchema(schemaJSON)
	if reject != nil {
		return in, reject
	}
	in.schemaBytes = []byte(schemaJSON)
	in.schemaSha256 = sha256HexBytes(in.schemaBytes)
	in.extractedText = extractDrawingText(schemaObj)

	var svgContent string
	if raw, ok := body["svgContent"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &svgContent) != nil || len(svgContent) == 0 {
		return in, invalid("/svgContent")
	}
	if len(svgContent) > maxDrawingSvgBytes {
		return in, drawingPayloadTooLargeProblem("svg_content", maxDrawingSvgBytes)
	}
	svgBytes := []byte(svgContent)
	if reject := validateDrawingSVG(svgBytes); reject != nil {
		return in, reject
	}
	in.svgBytes = svgBytes
	in.svgSha256 = sha256HexBytes(svgBytes)

	if raw, ok := body["pngBase64"]; ok && string(raw) != "null" {
		var encoded string
		if json.Unmarshal(raw, &encoded) != nil || len(encoded) == 0 {
			return in, invalid("/pngBase64")
		}
		decoded, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if err != nil || len(decoded) == 0 {
			return in, invalid("/pngBase64")
		}
		if len(decoded) > maxDrawingPngBytes {
			return in, drawingPayloadTooLargeProblem("png_base64", maxDrawingPngBytes)
		}
		if !bytes.HasPrefix(decoded, pngMagicHeader) {
			return in, invalid("/pngBase64")
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(decoded))
		if err != nil || cfg.Width < 1 || cfg.Height < 1 {
			return in, invalid("/pngBase64")
		}
		in.hasPng = true
		in.pngBytes = decoded
		in.pngSha256 = sha256HexBytes(decoded)
	}

	var ok bool
	in.widthPx, ok = parseStrictJSONInt(body["widthPx"], 1, maxDrawingDimensionPx)
	if !ok {
		return in, invalid("/widthPx")
	}
	in.heightPx, ok = parseStrictJSONInt(body["heightPx"], 1, maxDrawingDimensionPx)
	if !ok {
		return in, invalid("/heightPx")
	}
	return in, nil
}

func parseStrictJSONInt(raw json.RawMessage, minVal, maxVal int) (int, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil {
		return 0, false
	}
	num, ok := tok.(json.Number)
	if !ok {
		return 0, false
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return 0, false
	}
	val, err := num.Int64()
	if err != nil || val < int64(minVal) || val > int64(maxVal) {
		return 0, false
	}
	return int(val), true
}

func validateDrawingSchema(raw string) (map[string]any, *projectResponse) {
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	obj, ok := parsed.(map[string]any)
	if !ok || obj == nil {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	versionNum, ok := obj["schemaVersion"].(json.Number)
	if !ok {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	version, err := versionNum.Int64()
	if err != nil || version != 1 {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	if _, ok := obj["elements"].([]any); !ok {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	if _, ok := obj["edges"].([]any); !ok {
		return nil, problem("DRAWING_SCHEMA_INVALID")
	}
	return obj, nil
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

// validateDrawingSVG enforces complete XML root <svg> validation via
// svgDetected and blocks XSS vectors, event handlers, dangerous URIs,
// external http(s):// references, <foreignObject>, and CSS @import.
func validateDrawingSVG(data []byte) *projectResponse {
	if !svgDetected(data) {
		return problem("DRAWING_SVG_UNSAFE")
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
			return problem("DRAWING_SVG_UNSAFE")
		}
		switch tok := token.(type) {
		case xml.StartElement:
			local := strings.ToLower(tok.Name.Local)
			if local == "script" || local == "foreignobject" {
				return problem("DRAWING_SVG_UNSAFE")
			}
			if local == "style" {
				styleDepth++
			}
			for _, attr := range tok.Attr {
				attrName := strings.ToLower(attr.Name.Local)
				attrSpace := strings.ToLower(attr.Name.Space)
				if isEventHandlerAttr(attrName) {
					return problem("DRAWING_SVG_UNSAFE")
				}
				compact := stripASCIIWhitespaceAndControl(strings.ToLower(attr.Value))
				if containsDangerousURI(compact) {
					return problem("DRAWING_SVG_UNSAFE")
				}
				isXMLNS := attrName == "xmlns" || attrSpace == "xmlns"
				if !isXMLNS && containsExternalHTTP(compact) {
					return problem("DRAWING_SVG_UNSAFE")
				}
				if attrName == "style" && containsCSSImport(attr.Value) {
					return problem("DRAWING_SVG_UNSAFE")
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
				return problem("DRAWING_SVG_UNSAFE")
			}
			if styleDepth > 0 && (containsCSSImport(raw) || containsExternalHTTP(compact)) {
				return problem("DRAWING_SVG_UNSAFE")
			}
		case xml.ProcInst:
			if !strings.EqualFold(tok.Target, "xml") {
				compact := stripASCIIWhitespaceAndControl(strings.ToLower(string(tok.Inst)))
				if containsDangerousURI(compact) || containsExternalHTTP(compact) || containsCSSImport(string(tok.Inst)) {
					return problem("DRAWING_SVG_UNSAFE")
				}
			}
		case xml.Directive:
			compact := stripASCIIWhitespaceAndControl(strings.ToLower(string(tok)))
			if containsExternalHTTP(compact) || strings.Contains(compact, "<!entity") {
				return problem("DRAWING_SVG_UNSAFE")
			}
		}
	}
}

func extractTextValue(val any) string {
	return extractTextValueDepth(val, 0)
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

func extractDrawingText(schema map[string]any) string {
	if schema == nil {
		return ""
	}
	seen := map[string]bool{}
	tokens := []string{}
	add := func(raw any) {
		text := strings.Join(strings.Fields(extractTextValue(raw)), " ")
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
	if utf8.RuneCountInString(joined) <= maxDrawingExtractedTextRunes {
		return joined
	}
	runes := []rune(joined)
	return string(runes[:maxDrawingExtractedTextRunes])
}

func drawingObjectKeys(projectID, drawingID string, version int, hasPng bool) (schemaKey, svgKey, pngKey string) {
	prefix := "drawings/" + projectID + "/" + drawingID + "/v" + strconv.Itoa(version)
	schemaKey = prefix + ".schema.json"
	svgKey = prefix + ".svg"
	if hasPng {
		pngKey = prefix + ".png"
	}
	return schemaKey, svgKey, pngKey
}

func (s *projectSession) storeDrawingArtifact(key string, body []byte, mediaType string) (*projectResponse, error) {
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	if err := s.storage.Put(s.ctx, key, body, mediaType); err != nil {
		slog.Default().Warn("drawing object write failed; no metadata committed", "operation", "put", "key", key, "error", err.Error())
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	store := s.storage
	s.cleanup = append(s.cleanup, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := store.Delete(ctx, key); err != nil {
			slog.Default().Error("orphaned drawing object after failed commit; unreferenced and never served", "key", key, "error", err.Error())
		}
	})
	return nil, nil
}

func (s *projectSession) storeDrawingArtifacts(projectID, drawingID string, version int, in drawingUploadInput) (schemaKey, svgKey string, pngKey *string, reject *projectResponse, err error) {
	relSchema, relSvg, relPng := drawingObjectKeys(projectID, drawingID, version, in.hasPng)
	schemaKey = s.storage.Key(relSchema)
	svgKey = s.storage.Key(relSvg)
	if reject, err = s.storeDrawingArtifact(schemaKey, in.schemaBytes, "application/json"); reject != nil || err != nil {
		return "", "", nil, reject, err
	}
	if reject, err = s.storeDrawingArtifact(svgKey, in.svgBytes, "image/svg+xml"); reject != nil || err != nil {
		return "", "", nil, reject, err
	}
	if in.hasPng {
		fullPng := s.storage.Key(relPng)
		pngKey = &fullPng
		if reject, err = s.storeDrawingArtifact(fullPng, in.pngBytes, "image/png"); reject != nil || err != nil {
			return "", "", nil, reject, err
		}
	}
	return schemaKey, svgKey, pngKey, nil, nil
}

func (s *projectSession) findDrawingIdempotencyReplay(projectID, operation, drawingID, idempotencyKey, fingerprint string) (*projectResponse, error) {
	var storedFingerprint string
	var storedBody []byte
	var err error
	if drawingID == "" {
		err = s.tx.QueryRow(s.ctx, `SELECT payload->>'requestFingerprint', payload->'responseBody'
 FROM outbox_events
 WHERE project_id=$1
   AND event_type=$2
   AND payload->>'actorId'=$3
   AND payload->>'operation'=$4
   AND payload->>'idempotencyKey'=$5
   AND occurred_at > clock_timestamp() - interval '24 hours'
 ORDER BY occurred_at DESC
 LIMIT 1`, projectID, drawingEventType, s.principal, operation, idempotencyKey).Scan(&storedFingerprint, &storedBody)
	} else {
		err = s.tx.QueryRow(s.ctx, `SELECT payload->>'requestFingerprint', payload->'responseBody'
 FROM outbox_events
 WHERE project_id=$1
   AND event_type=$2
   AND aggregate_id=$6
   AND payload->>'actorId'=$3
   AND payload->>'operation'=$4
   AND payload->>'idempotencyKey'=$5
   AND occurred_at > clock_timestamp() - interval '24 hours'
 ORDER BY occurred_at DESC
 LIMIT 1`, projectID, drawingEventType, s.principal, operation, idempotencyKey, drawingID).Scan(&storedFingerprint, &storedBody)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if storedFingerprint != fingerprint {
		return problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	var replayed coreapi.DrawingRevision
	if err = json.Unmarshal(storedBody, &replayed); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: replayed}, nil
}

func (s *projectSession) recordDrawingAuditEvent(projectID, drawingID string, version int, operation, idempotencyKey, fingerprint string, in drawingUploadInput, created coreapi.DrawingRevision) error {
	eventID := newEntityID("evt")
	payload, err := json.Marshal(map[string]any{
		"id":                 eventID,
		"eventType":          drawingEventType,
		"projectId":          projectID,
		"drawingId":          drawingID,
		"version":            version,
		"actorId":            s.principal,
		"operation":          operation,
		"idempotencyKey":     idempotencyKey,
		"requestFingerprint": fingerprint,
		"svgSha256":          in.svgSha256,
		"schemaSha256":       in.schemaSha256,
		"hasPng":             in.hasPng,
		"responseBody":       created,
	})
	if err != nil {
		return err
	}
	// Drawing audit events use their own event_type and commit pre-marked as
	// processed so the Worker outbox loop never claims them and core_change_audit
	// stays strictly aligned with core.change.v1.
	_, err = s.tx.Exec(s.ctx, `INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at, processed_at)
 VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
		eventID, projectID, drawingEventType, drawingID, string(payload), created.CreatedAt)
	return err
}

func (s *projectSession) loadDrawing(projectID, drawingID string, write bool) (drawingRow, *projectResponse, error) {
	var row drawingRow
	if !idPattern.MatchString(drawingID) {
		return row, invalid("/drawingId"), nil
	}
	query := `SELECT id, project_id, title, current_version FROM drawings WHERE id=$1 AND project_id=$2`
	if write {
		query += ` FOR UPDATE`
	}
	err := s.tx.QueryRow(s.ctx, query, drawingID, projectID).Scan(&row.id, &row.projectID, &row.title, &row.currentVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func (s *projectSession) loadDrawingRevisionRecord(projectID, drawingID string, version int) (drawingRevisionRecord, *projectResponse, error) {
	var rec drawingRevisionRecord
	if !idPattern.MatchString(drawingID) || version < 1 {
		return rec, problem("MALFORMED_REQUEST"), nil
	}
	var pngKey *string
	err := s.tx.QueryRow(s.ctx, `SELECT dr.drawing_id, dr.project_id, dr.version, d.title,
 dr.schema_object_key, dr.schema_sha256, dr.schema_byte_size,
 dr.svg_object_key, dr.svg_sha256, dr.svg_byte_size,
 dr.png_object_key, dr.width_px, dr.height_px, dr.created_at
 FROM drawing_revisions dr
 JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
 WHERE dr.drawing_id=$1 AND dr.project_id=$2 AND dr.version=$3`, drawingID, projectID, version).
		Scan(&rec.drawingID, &rec.projectID, &rec.version, &rec.title,
			&rec.schemaKey, &rec.schemaSha256, &rec.schemaByteSize,
			&rec.svgKey, &rec.svgSha256, &rec.svgByteSize,
			&pngKey, &rec.widthPx, &rec.heightPx, &rec.createdAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return rec, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return rec, nil, err
	}
	rec.hasPng = pngKey != nil
	return rec, nil, nil
}

func (s *projectSession) createProjectDrawing(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	in, reject := validateDrawingInput(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	if replay, err := s.findDrawingIdempotencyReplay(projectID, opDrawingCreate, "", idempotency, fingerprint); replay != nil || err != nil {
		return replay, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	drawingID := newEntityID("drw")
	schemaKey, svgKey, pngKey, reject, err := s.storeDrawingArtifacts(projectID, drawingID, 1, in)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
 VALUES($1, $2, $3, 1, $4)`, drawingID, projectID, in.title, s.principal); err != nil {
		return nil, err
	}
	var pngSha *string
	var pngSize *int
	if in.hasPng {
		pngSha = &in.pngSha256
		sz := len(in.pngBytes)
		pngSize = &sz
	}
	var createdAt time.Time
	if err = s.tx.QueryRow(s.ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
 RETURNING created_at`,
		drawingID, projectID,
		schemaKey, in.schemaSha256, len(in.schemaBytes),
		svgKey, in.svgSha256, len(in.svgBytes),
		pngKey, pngSha, pngSize,
		in.widthPx, in.heightPx, in.extractedText, s.principal).Scan(&createdAt); err != nil {
		return nil, err
	}
	created := coreapi.DrawingRevision{
		DrawingId: drawingID,
		Version:   1,
		Title:     in.title,
		WidthPx:   in.widthPx,
		HeightPx:  in.heightPx,
		SvgSha256: in.svgSha256,
		HasPng:    in.hasPng,
		CreatedAt: createdAt,
	}
	if err = s.recordDrawingAuditEvent(projectID, drawingID, 1, opDrawingCreate, idempotency, fingerprint, in, created); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: created}, nil
}

func (s *projectSession) createDrawingRevision(req coreapi.CreateDrawingRevisionRequestObject) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(req.ProjectId, false)
	if reject != nil || err != nil {
		return reject, err
	}
	row, reject, err := s.loadDrawing(req.ProjectId, req.DrawingId, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	in, reject := validateDrawingInput(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	if replay, err := s.findDrawingIdempotencyReplay(req.ProjectId, opDrawingRevisionCreate, req.DrawingId, idempotency, fingerprint); replay != nil || err != nil {
		return replay, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	nextVersion := row.currentVersion + 1
	title := row.title
	if in.hasTitle {
		title = in.title
	}
	schemaKey, svgKey, pngKey, reject, err := s.storeDrawingArtifacts(req.ProjectId, req.DrawingId, nextVersion, in)
	if reject != nil || err != nil {
		return reject, err
	}
	var pngSha *string
	var pngSize *int
	if in.hasPng {
		pngSha = &in.pngSha256
		sz := len(in.pngBytes)
		pngSize = &sz
	}
	var createdAt time.Time
	if err = s.tx.QueryRow(s.ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
 RETURNING created_at`,
		req.DrawingId, nextVersion, req.ProjectId,
		schemaKey, in.schemaSha256, len(in.schemaBytes),
		svgKey, in.svgSha256, len(in.svgBytes),
		pngKey, pngSha, pngSize,
		in.widthPx, in.heightPx, in.extractedText, s.principal).Scan(&createdAt); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE drawings SET current_version=$2, title=$3, updated_at=clock_timestamp() WHERE id=$1`,
		req.DrawingId, nextVersion, title); err != nil {
		return nil, err
	}
	created := coreapi.DrawingRevision{
		DrawingId: req.DrawingId,
		Version:   nextVersion,
		Title:     title,
		WidthPx:   in.widthPx,
		HeightPx:  in.heightPx,
		SvgSha256: in.svgSha256,
		HasPng:    in.hasPng,
		CreatedAt: createdAt,
	}
	if err = s.recordDrawingAuditEvent(req.ProjectId, req.DrawingId, nextVersion, opDrawingRevisionCreate, idempotency, fingerprint, in, created); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: created}, nil
}

func (s *projectSession) getDrawingRevision(projectID, drawingID string, version int) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusUnprocessableEntity {
			return problem("MALFORMED_REQUEST"), nil
		}
		return reject, err
	}
	rec, reject, err := s.loadDrawingRevisionRecord(projectID, drawingID, version)
	if reject != nil || err != nil {
		return reject, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DrawingRevision{
			DrawingId: rec.drawingID,
			Version:   rec.version,
			Title:     rec.title,
			WidthPx:   rec.widthPx,
			HeightPx:  rec.heightPx,
			SvgSha256: rec.svgSha256,
			HasPng:    rec.hasPng,
			CreatedAt: rec.createdAt,
		},
	}, nil
}

func (s *projectSession) getDrawingRevisionSvg(projectID, drawingID string, version int) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusUnprocessableEntity {
			return problem("MALFORMED_REQUEST"), nil
		}
		return reject, err
	}
	rec, reject, err := s.loadDrawingRevisionRecord(projectID, drawingID, version)
	if reject != nil || err != nil {
		return reject, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	svgBytes, err := s.storage.Get(s.ctx, rec.svgKey)
	if err != nil {
		slog.Default().Warn("drawing svg object read failed", "operation", "get", "error", err.Error())
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	if len(svgBytes) != rec.svgByteSize || sha256HexBytes(svgBytes) != rec.svgSha256 {
		return nil, errors.New("drawing " + drawingID + " version " + strconv.Itoa(version) + " svg bytes differ from committed metadata")
	}
	return &projectResponse{
		status:      http.StatusOK,
		raw:         svgBytes,
		contentType: "image/svg+xml",
		headers: map[string]string{
			"X-Content-Type-Options":  "nosniff",
			"Content-Security-Policy": "sandbox",
			"Cache-Control":           "private, max-age=31536000, immutable",
		},
	}, nil
}

func (s *projectSession) getDrawingRevisionSchema(projectID, drawingID string, version int) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusUnprocessableEntity {
			return problem("MALFORMED_REQUEST"), nil
		}
		return reject, err
	}
	rec, reject, err := s.loadDrawingRevisionRecord(projectID, drawingID, version)
	if reject != nil || err != nil {
		return reject, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	schemaBytes, err := s.storage.Get(s.ctx, rec.schemaKey)
	if err != nil {
		slog.Default().Warn("drawing schema object read failed", "operation", "get", "error", err.Error())
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	if len(schemaBytes) != rec.schemaByteSize || sha256HexBytes(schemaBytes) != rec.schemaSha256 {
		return nil, errors.New("drawing " + drawingID + " version " + strconv.Itoa(version) + " schema bytes differ from committed metadata")
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DrawingRevisionSchema{
			DrawingId:    rec.drawingID,
			Version:      rec.version,
			Title:        rec.title,
			SchemaJson:   string(schemaBytes),
			SchemaSha256: rec.schemaSha256,
		},
	}, nil
}
