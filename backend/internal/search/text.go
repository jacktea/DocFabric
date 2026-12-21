package search

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

// DrawingTextRef identifies one immutable drawing revision referenced by a
// drawingBlock in KDoc.
type DrawingTextRef struct {
	DrawingID string
	Version   int64
}

// DrawingTextKey returns the canonical map key "<drawingId>:<version>" for
// passing preloaded drawing_revisions.extracted_text into search projection.
func DrawingTextKey(drawingID string, version int64) string {
	return fmt.Sprintf("%s:%d", drawingID, version)
}

// PlainText extracts the searchable text of one KDoc V1 body by delegating to
// pkg/kdoc.ExtractIndex. Block-level segments are separated by newlines; the
// result is trimmed and deterministic.
func PlainText(body any) string {
	return PlainTextWithDrawings(body, nil)
}

// PlainTextWithDrawings extracts searchable text from a KDoc V1 body and
// enriches drawingBlock nodes with preloaded drawing_revisions.extracted_text.
func PlainTextWithDrawings(body any, drawingTexts map[string]string) string {
	doc, ok := body.(map[string]any)
	if !ok {
		return ""
	}
	return kdoc.ExtractIndexWithOptions(doc, kdoc.ExtractOptions{
		DrawingTexts: drawingTexts,
	}).PlainText
}

// CollectDrawingRefs walks a decoded KDoc V1 body via pkg/kdoc.ExtractIndex
// and returns all distinct (drawingId, version) pairs referenced by
// drawingBlock nodes.
func CollectDrawingRefs(body any) []DrawingTextRef {
	doc, ok := body.(map[string]any)
	if !ok {
		return nil
	}
	extracted := kdoc.ExtractIndex(doc).DrawingRefs
	if len(extracted) == 0 {
		return nil
	}
	refs := make([]DrawingTextRef, len(extracted))
	for i, ref := range extracted {
		refs[i] = DrawingTextRef{DrawingID: ref.DrawingID, Version: ref.Version}
	}
	return refs
}

// CollectDrawingRefsFromRaw inspects raw JSON KDoc payloads and returns distinct
// (drawingId, version) references, skipping JSON decoding when "drawingBlock"
// does not appear in the raw bytes.
func CollectDrawingRefsFromRaw(rawBodies ...[]byte) []DrawingTextRef {
	seen := map[string]bool{}
	var out []DrawingTextRef
	marker := []byte(`"drawingBlock"`)
	for _, raw := range rawBodies {
		if len(raw) == 0 || !bytes.Contains(raw, marker) {
			continue
		}
		var body any
		if err := json.Unmarshal(raw, &body); err != nil {
			continue
		}
		for _, ref := range CollectDrawingRefs(body) {
			key := DrawingTextKey(ref.DrawingID, ref.Version)
			if !seen[key] {
				seen[key] = true
				out = append(out, ref)
			}
		}
	}
	return out
}

// CollectDrawingRefsFromPublicationManifest returns every distinct
// (drawingId, version) referenced by drawingBlock nodes inside the inline KDoc
// bodies of a Publication Manifest (V1/V2/V3). The manifest envelope itself has
// no top-level "content", so CollectDrawingRefsFromRaw cannot be applied to it
// directly; each documents[*].body is walked instead.
func CollectDrawingRefsFromPublicationManifest(manifestBytes []byte) ([]DrawingTextRef, error) {
	var manifest struct {
		Documents []struct {
			Body json.RawMessage `json:"body"`
		} `json:"documents"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return nil, fmt.Errorf("parse publication manifest for drawing refs: %w", err)
	}
	bodies := make([][]byte, 0, len(manifest.Documents))
	for _, document := range manifest.Documents {
		if len(document.Body) > 0 {
			bodies = append(bodies, document.Body)
		}
	}
	return CollectDrawingRefsFromRaw(bodies...), nil
}

// LoadDrawingTexts batch-loads drawing_revisions.extracted_text for the given
// project-scoped (drawingId, version) references. When refs is empty, no query
// is issued.
func LoadDrawingTexts(ctx context.Context, q Queryer, projectID string, refs []DrawingTextRef) (map[string]string, error) {
	if q == nil || projectID == "" || len(refs) == 0 {
		return nil, nil
	}
	wanted := make(map[string]bool, len(refs))
	drawingIDs := make([]string, 0, len(refs))
	seenID := make(map[string]bool, len(refs))
	for _, ref := range refs {
		if ref.DrawingID == "" || ref.Version < 1 {
			continue
		}
		wanted[DrawingTextKey(ref.DrawingID, ref.Version)] = true
		if !seenID[ref.DrawingID] {
			seenID[ref.DrawingID] = true
			drawingIDs = append(drawingIDs, ref.DrawingID)
		}
	}
	if len(drawingIDs) == 0 {
		return nil, nil
	}
	rows, err := q.Query(ctx, `SELECT dr.drawing_id, dr.version, dr.extracted_text
 FROM drawing_revisions dr
 WHERE dr.project_id=$1 AND dr.drawing_id = ANY($2)`, projectID, drawingIDs)
	if err != nil {
		return nil, fmt.Errorf("load drawing extracted text: %w", err)
	}
	defer rows.Close()
	out := make(map[string]string, len(wanted))
	for rows.Next() {
		var id string
		var version int64
		var extracted string
		if err := rows.Scan(&id, &version, &extracted); err != nil {
			return nil, fmt.Errorf("scan drawing extracted text: %w", err)
		}
		key := DrawingTextKey(id, version)
		if wanted[key] && strings.TrimSpace(extracted) != "" {
			out[key] = extracted
		}
	}
	return out, rows.Err()
}
