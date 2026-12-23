package search

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

// DefaultMaxChunkRunes bounds the body size of one semantic KDoc chunk before
// splitting on top-level block boundaries within a heading section.
const DefaultMaxChunkRunes = 1200

// ChunkOptions configures semantic KDoc chunking.
type ChunkOptions struct {
	MaxChunkRunes int
	DrawingTexts  map[string]string
}

// SemanticChunk is one coherent KDoc segment ready for embedding and projection.
type SemanticChunk struct {
	HeadingPath  []string
	BodyText     string
	StartBlockID *string
	BlockIDs     []string
	ChunkIndex   int
}

type kdocBlockText struct {
	id       string
	nodeType string
	level    int
	text     string
}

type headingEntry struct {
	level int
	title string
}

// ChunkKDocBody splits a decoded KDoc V1 document along its heading tree and
// top-level block boundaries. Atomic blocks (codeBlock, table, callout, steps,
// tabs, details, lists) are never split internally. Adjacent chunks in an
// oversized section carry a 1-block overlap when size permits.
func ChunkKDocBody(body any, opts ChunkOptions) []SemanticChunk {
	maxRunes := opts.MaxChunkRunes
	if maxRunes <= 0 {
		maxRunes = DefaultMaxChunkRunes
	}

	var topBlocks []kdocBlockText
	if doc, ok := body.(map[string]any); ok {
		for _, raw := range contentOf(doc) {
			block, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			nodeType, _ := block["type"].(string)
			blockID, _ := block["id"].(string)
			text := renderSingleBlockText(block, opts.DrawingTexts)
			level := 0
			if nodeType == "heading" {
				if attrs, ok := block["attrs"].(map[string]any); ok {
					if lvl, ok := attrs["level"].(float64); ok {
						level = int(lvl)
					} else if lvlInt, ok := attrs["level"].(int); ok {
						level = lvlInt
					}
				}
				if level < 1 || level > 6 {
					level = 1
				}
			}
			if strings.TrimSpace(text) == "" {
				continue
			}
			topBlocks = append(topBlocks, kdocBlockText{
				id:       blockID,
				nodeType: nodeType,
				level:    level,
				text:     text,
			})
		}
	}

	if len(topBlocks) == 0 {
		return []SemanticChunk{{
			HeadingPath:  []string{},
			BodyText:     "",
			StartBlockID: nil,
			BlockIDs:     []string{},
			ChunkIndex:   0,
		}}
	}

	var chunks []SemanticChunk
	var stack []headingEntry
	var current []kdocBlockText
	currentRunes := 0
	currentPath := []string{}

	snapshotPath := func() []string {
		out := make([]string, len(stack))
		for i, h := range stack {
			out[i] = h.title
		}
		return out
	}

	flush := func() {
		if len(current) == 0 {
			return
		}
		var sb strings.Builder
		blockIDs := make([]string, 0, len(current))
		seenIDs := make(map[string]bool, len(current))
		for i, b := range current {
			if i > 0 {
				sb.WriteByte('\n')
			}
			sb.WriteString(b.text)
			if b.id != "" && !seenIDs[b.id] {
				seenIDs[b.id] = true
				blockIDs = append(blockIDs, b.id)
			}
		}
		var startID *string
		if len(blockIDs) > 0 {
			first := blockIDs[0]
			startID = &first
		}
		hp := make([]string, len(currentPath))
		copy(hp, currentPath)
		chunks = append(chunks, SemanticChunk{
			HeadingPath:  hp,
			BodyText:     sb.String(),
			StartBlockID: startID,
			BlockIDs:     blockIDs,
			ChunkIndex:   len(chunks),
		})
	}

	for _, b := range topBlocks {
		if b.nodeType == "heading" {
			flush()
			for len(stack) > 0 && stack[len(stack)-1].level >= b.level {
				stack = stack[:len(stack)-1]
			}
			stack = append(stack, headingEntry{level: b.level, title: strings.TrimSpace(b.text)})
			currentPath = snapshotPath()
			current = []kdocBlockText{b}
			currentRunes = utf8.RuneCountInString(b.text)
			continue
		}

		bRunes := utf8.RuneCountInString(b.text)
		if len(current) > 0 && currentRunes+1+bRunes > maxRunes {
			prevLast := current[len(current)-1]
			hadMultiple := len(current) >= 2
			flush()
			// Carry 1-block overlap within the same heading section when it fits cleanly.
			if hadMultiple && prevLast.nodeType != "heading" {
				overlapRunes := utf8.RuneCountInString(prevLast.text)
				if overlapRunes+1+bRunes <= maxRunes {
					current = []kdocBlockText{prevLast, b}
					currentRunes = overlapRunes + 1 + bRunes
					continue
				}
			}
			current = []kdocBlockText{b}
			currentRunes = bRunes
			continue
		}

		if len(current) > 0 {
			currentRunes += 1 + bRunes
		} else {
			currentRunes = bRunes
		}
		current = append(current, b)
	}
	flush()

	return chunks
}

func contentOf(node map[string]any) []any {
	content, _ := node["content"].([]any)
	return content
}

func renderSingleBlockText(block map[string]any, drawingTexts map[string]string) string {
	return kdoc.ExtractIndexWithOptions(kdoc.Document{
		"type":    "document",
		"content": []any{block},
	}, kdoc.ExtractOptions{
		DrawingTexts: drawingTexts,
	}).PlainText
}

func extractKDocTopBlockIDs(body any, drawingTexts map[string]string) []string {
	doc, ok := body.(map[string]any)
	if !ok {
		return []string{}
	}
	ids := []string{}
	seen := map[string]bool{}
	for _, raw := range contentOf(doc) {
		block, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if strings.TrimSpace(renderSingleBlockText(block, drawingTexts)) == "" {
			continue
		}
		if id, ok := block["id"].(string); ok && id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids
}

// ChunkEmbeddingInput builds the canonical text fed to the Embedding model and
// hashed into contentHash.
func ChunkEmbeddingInput(title string, headingPath []string, bodyText string) string {
	var sb strings.Builder
	sb.WriteString(strings.TrimSpace(title))
	if len(headingPath) > 0 {
		sb.WriteByte('\n')
		sb.WriteString(strings.Join(headingPath, " > "))
	}
	if strings.TrimSpace(bodyText) != "" {
		sb.WriteString("\n\n")
		sb.WriteString(bodyText)
	}
	return sb.String()
}

// ChunkContentHash computes the SHA-256 hex digest of the canonical embedding input.
func ChunkContentHash(embeddingInput string) string {
	sum := sha256.Sum256([]byte(embeddingInput))
	return hex.EncodeToString(sum[:])
}

// EmbeddingModelKey computes the stable organization-independent model fingerprint
// combining model name, dimensions, and baseURL digest.
func EmbeddingModelKey(baseURL, model string, dimensions int) string {
	urlDigest := sha256.Sum256([]byte(strings.TrimRight(strings.TrimSpace(baseURL), "/")))
	shortURL := hex.EncodeToString(urlDigest[:])[:12]
	trimmedModel := strings.TrimSpace(model)
	key := fmt.Sprintf("%s:d%d:%s", trimmedModel, dimensions, shortURL)
	if len(key) <= 256 {
		return key
	}
	fullDigest := sha256.Sum256([]byte(key))
	return fmt.Sprintf("m-%s:d%d:%s", hex.EncodeToString(fullDigest[:])[:32], dimensions, shortURL)
}

// BuildAdminDocumentChunks projects one active document variant into admin semantic chunks.
func BuildAdminDocumentChunks(row TruthRow, modelKey string, opts ChunkOptions) ([]AdminChunkDocument, error) {
	var body any
	if len(row.Body) > 0 {
		if err := json.Unmarshal(row.Body, &body); err != nil {
			return nil, fmt.Errorf("working copy body: %w", err)
		}
	}
	chunks := ChunkKDocBody(body, opts)
	out := make([]AdminChunkDocument, 0, len(chunks))
	docID := row.DocumentID
	spaceID := row.SpaceID
	state := row.EditorialState
	aud := row.Audience
	updatedAt := FormatTime(row.UpdatedAt)
	for _, c := range chunks {
		hash := ChunkContentHash(ChunkEmbeddingInput(row.Title, c.HeadingPath, c.BodyText))
		chunkKey := AdminChunkKeyFormat(row.ProjectID, "document", row.DocumentID, row.Locale, c.ChunkIndex)
		out = append(out, AdminChunkDocument{
			Schema:            "search-projection",
			Version:           1,
			Projection:        "admin_chunk",
			ChunkKey:          chunkKey,
			IndexID:           AdminChunkIndexKeyFormat(row.ProjectID, "document", row.DocumentID, row.Locale, c.ChunkIndex),
			Kind:              "document",
			ProjectID:         row.ProjectID,
			SpaceID:           &spaceID,
			DocumentID:        &docID,
			EntityID:          row.DocumentID,
			Locale:            row.Locale,
			EditorialState:    &state,
			Audience:          &aud,
			Title:             row.Title,
			HeadingPath:       c.HeadingPath,
			BodyText:          c.BodyText,
			StartBlockID:      c.StartBlockID,
			BlockIDs:          c.BlockIDs,
			ChunkIndex:        c.ChunkIndex,
			ContentHash:       hash,
			EmbeddingModelKey: modelKey,
			UpdatedAt:         updatedAt,
		})
	}
	return out, nil
}

// BuildAdminFaqChunks projects one active FAQ variant into a single Q&A admin chunk.
func BuildAdminFaqChunks(row AdminFaqTruthRow, modelKey string) ([]AdminChunkDocument, error) {
	return BuildAdminFaqChunksWithDrawings(row, modelKey, nil)
}

// BuildAdminFaqChunksWithDrawings projects one active FAQ variant into a single
// Q&A admin chunk while enriching drawingBlock nodes with extracted_text.
func BuildAdminFaqChunksWithDrawings(row AdminFaqTruthRow, modelKey string, drawingTexts map[string]string) ([]AdminChunkDocument, error) {
	categories := []string{}
	if len(row.CategoryIDs) > 0 {
		if err := json.Unmarshal(row.CategoryIDs, &categories); err != nil {
			return nil, fmt.Errorf("faq category ids: %w", err)
		}
	}
	if categories == nil {
		categories = []string{}
	}
	var answer any
	if len(row.Answer) > 0 {
		if err := json.Unmarshal(row.Answer, &answer); err != nil {
			return nil, fmt.Errorf("faq working copy answer: %w", err)
		}
	}
	bodyText := PlainTextWithDrawings(answer, drawingTexts)
	blockIDs := extractKDocTopBlockIDs(answer, drawingTexts)
	var startID *string
	if len(blockIDs) > 0 {
		first := blockIDs[0]
		startID = &first
	}
	faqID := row.FaqID
	state := row.State
	aud := row.Audience
	headingPath := []string{}
	hash := ChunkContentHash(ChunkEmbeddingInput(row.Title, headingPath, bodyText))
	return []AdminChunkDocument{{
		Schema:            "search-projection",
		Version:           1,
		Projection:        "admin_chunk",
		ChunkKey:          AdminChunkKeyFormat(row.ProjectID, "faq", row.FaqID, row.Locale, 0),
		IndexID:           AdminChunkIndexKeyFormat(row.ProjectID, "faq", row.FaqID, row.Locale, 0),
		Kind:              "faq",
		ProjectID:         row.ProjectID,
		FaqID:             &faqID,
		EntityID:          row.FaqID,
		Locale:            row.Locale,
		EditorialState:    &state,
		Audience:          &aud,
		FaqCategoryIDs:    categories,
		Title:             row.Title,
		HeadingPath:       headingPath,
		BodyText:          bodyText,
		StartBlockID:      startID,
		BlockIDs:          blockIDs,
		ChunkIndex:        0,
		ContentHash:       hash,
		EmbeddingModelKey: modelKey,
		UpdatedAt:         FormatTime(row.UpdatedAt),
	}}, nil
}

// BuildAdminAPIChunks projects one active API definition summary into a single admin chunk.
func BuildAdminAPIChunks(row AdminAPITruthRow, modelKey string) []AdminChunkDocument {
	apiID := row.APIDefinitionID
	lifecycle := row.Lifecycle
	headingPath := []string{}
	hash := ChunkContentHash(ChunkEmbeddingInput(row.Name, headingPath, row.Description))
	return []AdminChunkDocument{{
		Schema:            "search-projection",
		Version:           1,
		Projection:        "admin_chunk",
		ChunkKey:          AdminChunkKeyFormat(row.ProjectID, "api_contract", row.APIDefinitionID, "und", 0),
		IndexID:           AdminChunkIndexKeyFormat(row.ProjectID, "api_contract", row.APIDefinitionID, "und", 0),
		Kind:              "api_contract",
		ProjectID:         row.ProjectID,
		APIDefinitionID:   &apiID,
		EntityID:          row.APIDefinitionID,
		Locale:            "und",
		Lifecycle:         &lifecycle,
		Title:             row.Name,
		HeadingPath:       headingPath,
		BodyText:          row.Description,
		StartBlockID:      nil,
		BlockIDs:          []string{},
		ChunkIndex:        0,
		ContentHash:       hash,
		EmbeddingModelKey: modelKey,
		UpdatedAt:         FormatTime(row.UpdatedAt),
	}}
}

// LoadAdminProjectChunks loads all non-deleted Document/FAQ/API chunks for one Project.
func LoadAdminProjectChunks(ctx context.Context, q Queryer, projectID, modelKey string, opts ChunkOptions) ([]AdminChunkDocument, error) {
	chunks := []AdminChunkDocument{}

	docRows, err := q.Query(ctx, truthSelect+` WHERE d.project_id=$1 AND d.document_kind = 'kdoc' AND d.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY d.id, v.locale`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin chunk document truth: %w", err)
	}
	var docTruthRows []TruthRow
	var rawBodies [][]byte
	for docRows.Next() {
		var truth TruthRow
		if e := docRows.Scan(&truth.DocumentID, &truth.ProjectID, &truth.SpaceID, &truth.OwnerUserID,
			&truth.Locale, &truth.EditorialState, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience, &truth.Body, &truth.UpdatedAt); e != nil {
			docRows.Close()
			return nil, fmt.Errorf("scan admin chunk document truth: %w", e)
		}
		docTruthRows = append(docTruthRows, truth)
		rawBodies = append(rawBodies, truth.Body)
	}
	if err := docRows.Err(); err != nil {
		docRows.Close()
		return nil, err
	}
	docRows.Close()

	faqRows, err := q.Query(ctx, faqTruthSelect+` WHERE f.project_id=$1 AND f.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY f.id, v.locale`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin chunk faq truth: %w", err)
	}
	var faqTruthRows []AdminFaqTruthRow
	for faqRows.Next() {
		var truth AdminFaqTruthRow
		if e := faqRows.Scan(&truth.FaqID, &truth.ProjectID,
			&truth.Locale, &truth.State, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience,
			&truth.Answer, &truth.UpdatedAt, &truth.CategoryIDs); e != nil {
			faqRows.Close()
			return nil, fmt.Errorf("scan admin chunk faq truth: %w", e)
		}
		faqTruthRows = append(faqTruthRows, truth)
		rawBodies = append(rawBodies, truth.Answer)
	}
	if err := faqRows.Err(); err != nil {
		faqRows.Close()
		return nil, err
	}
	faqRows.Close()

	drawingTexts, err := LoadDrawingTexts(ctx, q, projectID, CollectDrawingRefsFromRaw(rawBodies...))
	if err != nil {
		return nil, err
	}
	docOpts := opts
	if len(drawingTexts) > 0 && len(docOpts.DrawingTexts) == 0 {
		docOpts.DrawingTexts = drawingTexts
	}
	for _, truth := range docTruthRows {
		docChunks, e := BuildAdminDocumentChunks(truth, modelKey, docOpts)
		if e != nil {
			return nil, e
		}
		chunks = append(chunks, docChunks...)
	}
	for _, truth := range faqTruthRows {
		faqChunks, e := BuildAdminFaqChunksWithDrawings(truth, modelKey, docOpts.DrawingTexts)
		if e != nil {
			return nil, e
		}
		chunks = append(chunks, faqChunks...)
	}

	apiRows, err := q.Query(ctx, apiTruthSelect+` WHERE d.project_id=$1 AND d.deleted_at IS NULL ORDER BY d.id`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin chunk api truth: %w", err)
	}
	for apiRows.Next() {
		var truth AdminAPITruthRow
		if e := apiRows.Scan(&truth.APIDefinitionID, &truth.ProjectID, &truth.Name,
			&truth.Description, &truth.Lifecycle, &truth.OwnerUserID, &truth.OwnerTeamID, &truth.UpdatedAt,
			&truth.Revision, &truth.APIVersion, &truth.OpenapiVersion, &truth.ValidationState); e != nil {
			apiRows.Close()
			return nil, fmt.Errorf("scan admin chunk api truth: %w", e)
		}
		chunks = append(chunks, BuildAdminAPIChunks(truth, modelKey)...)
	}
	if err := apiRows.Err(); err != nil {
		apiRows.Close()
		return nil, err
	}
	apiRows.Close()

	sort.Slice(chunks, func(i, j int) bool { return chunks[i].ChunkKey < chunks[j].ChunkKey })
	return chunks, nil
}

// BuildReaderDocumentChunks projects every active-publication manifest document into semantic chunks.
func BuildReaderDocumentChunks(siteID, publicationID string, manifestBytes []byte, modelKey string, opts ChunkOptions) ([]ReaderChunkDocument, error) {
	manifest, err := parseReaderPublicationManifest(siteID, publicationID, manifestBytes)
	if err != nil {
		return nil, err
	}
	return buildReaderDocumentChunksFromManifest(siteID, publicationID, manifest, modelKey, opts)
}

func buildReaderDocumentChunksFromManifest(siteID, publicationID string, manifest PublicationManifest, modelKey string, opts ChunkOptions) ([]ReaderChunkDocument, error) {
	chunks := []ReaderChunkDocument{}
	seen := map[string]bool{}
	for _, entry := range manifest.Documents {
		var body any
		if len(entry.Body) > 0 {
			if err := json.Unmarshal(entry.Body, &body); err != nil {
				return nil, fmt.Errorf("parse manifest document %q body: %w", entry.DocumentID, err)
			}
		}
		docID := entry.DocumentID
		for _, c := range ChunkKDocBody(body, opts) {
			chunkKey := ReaderChunkKeyFormat(siteID, publicationID, "document", entry.DocumentID, entry.Locale.Target, c.ChunkIndex)
			if seen[chunkKey] {
				return nil, fmt.Errorf("publication manifest carries duplicate reader chunk %q", chunkKey)
			}
			seen[chunkKey] = true
			hash := ChunkContentHash(ChunkEmbeddingInput(entry.Title, c.HeadingPath, c.BodyText))
			chunks = append(chunks, ReaderChunkDocument{
				Schema:            "search-projection",
				Version:           1,
				Projection:        "reader_chunk",
				ChunkKey:          chunkKey,
				IndexID:           ReaderChunkIndexKeyFormat(siteID, publicationID, "document", entry.DocumentID, entry.Locale.Target, c.ChunkIndex),
				Kind:              "document",
				SiteID:            siteID,
				PublicationID:     publicationID,
				DocumentID:        &docID,
				EntityID:          entry.DocumentID,
				Revision:          entry.Revision,
				Locale:            entry.Locale.Target,
				ActualLocale:      entry.Locale.Actual,
				LocaleFallback:    entry.Locale.Fallback,
				Title:             entry.Title,
				HeadingPath:       c.HeadingPath,
				BodyText:          c.BodyText,
				Route:             entry.Route,
				Audience:          entry.Audience,
				StartBlockID:      c.StartBlockID,
				BlockIDs:          c.BlockIDs,
				ChunkIndex:        c.ChunkIndex,
				ContentHash:       hash,
				EmbeddingModelKey: modelKey,
			})
		}
	}
	sort.Slice(chunks, func(i, j int) bool { return chunks[i].ChunkKey < chunks[j].ChunkKey })
	return chunks, nil
}

// BuildReaderFaqChunks projects every active-publication FAQ entry into a single Q&A reader chunk.
func BuildReaderFaqChunks(siteID, publicationID string, manifestBytes []byte, payloads map[string][]byte, modelKey string) ([]ReaderChunkDocument, error) {
	return BuildReaderFaqChunksWithDrawings(siteID, publicationID, manifestBytes, payloads, modelKey, nil)
}

// BuildReaderFaqChunksWithDrawings projects every active-publication FAQ entry
// while enriching drawingBlock nodes with preloaded drawing_revisions.extracted_text.
func BuildReaderFaqChunksWithDrawings(siteID, publicationID string, manifestBytes []byte, payloads map[string][]byte, modelKey string, drawingTexts map[string]string) ([]ReaderChunkDocument, error) {
	manifest, err := parseReaderPublicationManifest(siteID, publicationID, manifestBytes)
	if err != nil {
		return nil, err
	}
	return buildReaderFaqChunksFromManifest(siteID, publicationID, manifest, payloads, modelKey, drawingTexts)
}

func buildReaderFaqChunksFromManifest(siteID, publicationID string, manifest PublicationManifest, payloads map[string][]byte, modelKey string, drawingTexts map[string]string) ([]ReaderChunkDocument, error) {
	expectedPayloadVersion := 1
	if manifest.Version == 3 {
		expectedPayloadVersion = 3
	}
	chunks := []ReaderChunkDocument{}
	seen := map[string]bool{}
	for _, entry := range manifest.Faqs {
		if entry.Scope != "project" || entry.ProjectID != manifest.Site.ProjectID {
			return nil, fmt.Errorf("publication FAQ %q invalid scope or projectId", entry.FaqID)
		}
		content, ok := payloads[FaqPayloadKey(entry.FaqID, entry.Locale.Target)]
		if !ok {
			return nil, fmt.Errorf("publication FAQ %q has no frozen payload for locale %q", entry.FaqID, entry.Locale.Target)
		}
		digest := sha256.Sum256(content)
		if hex.EncodeToString(digest[:]) != entry.Payload.SHA256 {
			return nil, fmt.Errorf("publication FAQ %q payload digest mismatch", entry.FaqID)
		}
		var payload PublicationFaqPayload
		if err := json.Unmarshal(content, &payload); err != nil {
			return nil, fmt.Errorf("parse publication FAQ %q payload: %w", entry.FaqID, err)
		}
		if payload.Schema != "faq-payload" || payload.Version != expectedPayloadVersion ||
			payload.FaqID != entry.FaqID || payload.Revision != entry.Revision ||
			payload.Locale.Target != entry.Locale.Target ||
			payload.Question != entry.Title || payload.Audience != entry.Audience ||
			payload.ProjectID != entry.ProjectID {
			return nil, fmt.Errorf("publication FAQ %q payload identity mismatch", entry.FaqID)
		}
		var answer any
		if len(payload.Answer) > 0 {
			if err := json.Unmarshal(payload.Answer, &answer); err != nil {
				return nil, fmt.Errorf("parse publication FAQ %q answer: %w", entry.FaqID, err)
			}
		}
		categoryKeys := make([]string, 0, len(payload.Categories))
		seenCategory := map[string]bool{}
		for _, category := range payload.Categories {
			key := FaqCategoryFilterKey(category.CategoryID)
			if !seenCategory[key] {
				seenCategory[key] = true
				categoryKeys = append(categoryKeys, key)
			}
		}
		sort.Strings(categoryKeys)

		bodyText := PlainTextWithDrawings(answer, drawingTexts)
		blockIDs := extractKDocTopBlockIDs(answer, drawingTexts)
		var startID *string
		if len(blockIDs) > 0 {
			first := blockIDs[0]
			startID = &first
		}
		faqID := entry.FaqID
		headingPath := []string{}
		chunkKey := ReaderChunkKeyFormat(siteID, publicationID, "faq", entry.FaqID, entry.Locale.Target, 0)
		if seen[chunkKey] {
			return nil, fmt.Errorf("publication manifest carries duplicate reader FAQ chunk %q", chunkKey)
		}
		seen[chunkKey] = true
		hash := ChunkContentHash(ChunkEmbeddingInput(entry.Title, headingPath, bodyText))
		chunks = append(chunks, ReaderChunkDocument{
			Schema:            "search-projection",
			Version:           1,
			Projection:        "reader_chunk",
			ChunkKey:          chunkKey,
			IndexID:           ReaderChunkIndexKeyFormat(siteID, publicationID, "faq", entry.FaqID, entry.Locale.Target, 0),
			Kind:              "faq",
			SiteID:            siteID,
			PublicationID:     publicationID,
			FaqID:             &faqID,
			EntityID:          entry.FaqID,
			Revision:          entry.Revision,
			Locale:            entry.Locale.Target,
			ActualLocale:      entry.Locale.Actual,
			LocaleFallback:    entry.Locale.Fallback,
			Title:             entry.Title,
			HeadingPath:       headingPath,
			BodyText:          bodyText,
			Route:             entry.Route,
			Audience:          entry.Audience,
			FaqCategoryKeys:   categoryKeys,
			StartBlockID:      startID,
			BlockIDs:          blockIDs,
			ChunkIndex:        0,
			ContentHash:       hash,
			EmbeddingModelKey: modelKey,
		})
	}
	sort.Slice(chunks, func(i, j int) bool { return chunks[i].ChunkKey < chunks[j].ChunkKey })
	return chunks, nil
}

// BuildReaderAPIChunks projects every active-publication API entry into a single summary chunk.
func BuildReaderAPIChunks(siteID, publicationID string, manifestBytes []byte, payloads map[string][]byte, modelKey string) ([]ReaderChunkDocument, error) {
	manifest, err := parseReaderPublicationManifest(siteID, publicationID, manifestBytes)
	if err != nil {
		return nil, err
	}
	return buildReaderAPIChunksFromManifest(siteID, publicationID, manifest, payloads, modelKey)
}

func buildReaderAPIChunksFromManifest(siteID, publicationID string, manifest PublicationManifest, payloads map[string][]byte, modelKey string) ([]ReaderChunkDocument, error) {
	chunks := []ReaderChunkDocument{}
	seen := map[string]bool{}
	for _, entry := range manifest.Apis {
		if entry.Scope != "project" || entry.ProjectID != manifest.Site.ProjectID {
			return nil, fmt.Errorf("publication API %q invalid scope or projectId", entry.APIDefinitionID)
		}
		content, ok := payloads[APIPayloadKey(entry.APIDefinitionID, entry.Locale.Target)]
		if !ok {
			return nil, fmt.Errorf("publication API %q has no frozen payload for locale %q", entry.APIDefinitionID, entry.Locale.Target)
		}
		digest := sha256.Sum256(content)
		if hex.EncodeToString(digest[:]) != entry.Payload.SHA256 {
			return nil, fmt.Errorf("publication API %q payload digest mismatch", entry.APIDefinitionID)
		}
		var payload PublicationAPIPayload
		if err := json.Unmarshal(content, &payload); err != nil {
			return nil, fmt.Errorf("parse publication API %q payload: %w", entry.APIDefinitionID, err)
		}
		if payload.Schema != "api-payload" || payload.Version != 1 ||
			payload.ProjectID != entry.ProjectID ||
			payload.APIDefinitionID != entry.APIDefinitionID ||
			payload.DefinitionRevision != entry.DefinitionRevision ||
			payload.APIVersion != entry.APIVersion ||
			payload.Locale.Target != entry.Locale.Target ||
			payload.Title != entry.Title {
			return nil, fmt.Errorf("publication API %q payload identity mismatch", entry.APIDefinitionID)
		}
		apiID := entry.APIDefinitionID
		headingPath := []string{}
		chunkKey := ReaderChunkKeyFormat(siteID, publicationID, "api_contract", entry.APIDefinitionID, entry.Locale.Target, 0)
		if seen[chunkKey] {
			return nil, fmt.Errorf("publication manifest carries duplicate reader API chunk %q", chunkKey)
		}
		seen[chunkKey] = true
		hash := ChunkContentHash(ChunkEmbeddingInput(entry.Title, headingPath, payload.Description))
		chunks = append(chunks, ReaderChunkDocument{
			Schema:            "search-projection",
			Version:           1,
			Projection:        "reader_chunk",
			ChunkKey:          chunkKey,
			IndexID:           ReaderChunkIndexKeyFormat(siteID, publicationID, "api_contract", entry.APIDefinitionID, entry.Locale.Target, 0),
			Kind:              "api_contract",
			SiteID:            siteID,
			PublicationID:     publicationID,
			APIDefinitionID:   &apiID,
			EntityID:          entry.APIDefinitionID,
			Revision:          entry.DefinitionRevision,
			Locale:            entry.Locale.Target,
			ActualLocale:      entry.Locale.Actual,
			LocaleFallback:    entry.Locale.Fallback,
			Title:             entry.Title,
			HeadingPath:       headingPath,
			BodyText:          payload.Description,
			Route:             entry.Route,
			Audience:          entry.Audience,
			StartBlockID:      nil,
			BlockIDs:          []string{},
			ChunkIndex:        0,
			ContentHash:       hash,
			EmbeddingModelKey: modelKey,
		})
	}
	sort.Slice(chunks, func(i, j int) bool { return chunks[i].ChunkKey < chunks[j].ChunkKey })
	return chunks, nil
}

// BuildReaderChunksForServing builds all Document, FAQ, and API chunks of one active Publication.
func BuildReaderChunksForServing(ctx context.Context, q Queryer, siteID string, serving *ReaderServing, modelKey string, opts ChunkOptions) ([]ReaderChunkDocument, error) {
	if serving == nil {
		return nil, nil
	}
	faqPayloads, err := LoadPublicationFaqPayloads(ctx, q, serving.PublicationID)
	if err != nil {
		return nil, err
	}
	rawBodies := make([][]byte, 0, 1+len(faqPayloads))
	rawBodies = append(rawBodies, serving.Manifest)
	for _, raw := range faqPayloads {
		rawBodies = append(rawBodies, raw)
	}
	drawingTexts, err := LoadDrawingTexts(ctx, q, serving.ProjectID, CollectDrawingRefsFromRaw(rawBodies...))
	if err != nil {
		return nil, err
	}
	docOpts := opts
	if len(drawingTexts) > 0 && len(docOpts.DrawingTexts) == 0 {
		docOpts.DrawingTexts = drawingTexts
	}
	// Parse the manifest once and reuse it for documents, FAQs and APIs. The
	// previous three calls each decoded the same multi-MB manifest.
	manifest, err := parseReaderPublicationManifest(siteID, serving.PublicationID, serving.Manifest)
	if err != nil {
		return nil, err
	}
	docChunks, err := buildReaderDocumentChunksFromManifest(siteID, serving.PublicationID, manifest, modelKey, docOpts)
	if err != nil {
		return nil, err
	}
	faqChunks, err := buildReaderFaqChunksFromManifest(siteID, serving.PublicationID, manifest, faqPayloads, modelKey, docOpts.DrawingTexts)
	if err != nil {
		return nil, err
	}
	apiPayloads, err := LoadPublicationAPIPayloads(ctx, q, serving.PublicationID)
	if err != nil {
		return nil, err
	}
	apiChunks, err := buildReaderAPIChunksFromManifest(siteID, serving.PublicationID, manifest, apiPayloads, modelKey)
	if err != nil {
		return nil, err
	}
	all := make([]ReaderChunkDocument, 0, len(docChunks)+len(faqChunks)+len(apiChunks))
	all = append(all, docChunks...)
	all = append(all, faqChunks...)
	all = append(all, apiChunks...)
	sort.Slice(all, func(i, j int) bool { return all[i].ChunkKey < all[j].ChunkKey })
	return all, nil
}

// LoadAdminAPITargetChunks loads admin chunks and missing apiDefinitionIds for the given API targets.
func LoadAdminAPITargetChunks(ctx context.Context, q Queryer, targets []ApiTarget, modelKey string) (chunks []AdminChunkDocument, missingFamilies []string, err error) {
	chunks = []AdminChunkDocument{}
	ids := make([]string, 0, len(targets))
	seenIDs := make(map[string]bool, len(targets))
	for _, target := range targets {
		if target.ApiDefinitionID == "" || seenIDs[target.ApiDefinitionID] {
			continue
		}
		seenIDs[target.ApiDefinitionID] = true
		ids = append(ids, target.ApiDefinitionID)
	}
	if len(ids) == 0 {
		return chunks, nil, nil
	}
	rows, e := q.Query(ctx, apiTruthSelect+` WHERE d.id = ANY($1::text[]) AND d.deleted_at IS NULL ORDER BY d.id`, ids)
	if e != nil {
		return nil, nil, fmt.Errorf("load admin chunk api target: %w", e)
	}
	foundByID := map[string]bool{}
	for rows.Next() {
		var truth AdminAPITruthRow
		if e := rows.Scan(&truth.APIDefinitionID, &truth.ProjectID, &truth.Name,
			&truth.Description, &truth.Lifecycle, &truth.OwnerUserID, &truth.OwnerTeamID, &truth.UpdatedAt,
			&truth.Revision, &truth.APIVersion, &truth.OpenapiVersion, &truth.ValidationState); e != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("scan admin chunk api target: %w", e)
		}
		foundByID[truth.APIDefinitionID] = true
		chunks = append(chunks, BuildAdminAPIChunks(truth, modelKey)...)
	}
	if e := rows.Err(); e != nil {
		rows.Close()
		return nil, nil, e
	}
	rows.Close()
	for _, id := range ids {
		if !foundByID[id] {
			missingFamilies = append(missingFamilies, id)
		}
	}
	return chunks, missingFamilies, nil
}

// LoadAdminFaqTargetChunks loads admin chunks plus missing FAQ families and variants for the given targets.
func LoadAdminFaqTargetChunks(ctx context.Context, q Queryer, targets []FaqTarget, modelKey string, opts ChunkOptions) (chunks []AdminChunkDocument, missingFamilies []string, missingVariants []ProjectionTarget, err error) {
	chunks = []AdminChunkDocument{}
	seenDocs := map[string]bool{}
	seenFam := map[string]bool{}
	seenVar := map[string]bool{}
	ids := make([]string, 0, len(targets))
	seenIDs := make(map[string]bool, len(targets))
	for _, target := range targets {
		if target.FaqID == "" || seenIDs[target.FaqID] {
			continue
		}
		seenIDs[target.FaqID] = true
		ids = append(ids, target.FaqID)
	}
	rowsByFaq := map[string][]AdminFaqTruthRow{}
	if len(ids) > 0 {
		rows, e := q.Query(ctx, faqTruthSelect+` WHERE f.id = ANY($1::text[]) AND f.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY f.id, v.locale`, ids)
		if e != nil {
			return nil, nil, nil, e
		}
		for rows.Next() {
			var truth AdminFaqTruthRow
			if e := rows.Scan(&truth.FaqID, &truth.ProjectID,
				&truth.Locale, &truth.State, &truth.Approved, &truth.Review,
				&truth.WCVersion, &truth.Title, &truth.Audience,
				&truth.Answer, &truth.UpdatedAt, &truth.CategoryIDs); e != nil {
				rows.Close()
				return nil, nil, nil, e
			}
			rowsByFaq[truth.FaqID] = append(rowsByFaq[truth.FaqID], truth)
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, nil, nil, e
		}
		rows.Close()
	}
	var collectedFaqs []AdminFaqTruthRow
	seenRows := map[string]bool{}
	appendOnce := func(truth AdminFaqTruthRow) {
		key := truth.FaqID + "\x00" + truth.Locale
		if seenRows[key] {
			return
		}
		seenRows[key] = true
		collectedFaqs = append(collectedFaqs, truth)
	}
	for _, target := range targets {
		variants := rowsByFaq[target.FaqID]
		matching := make([]AdminFaqTruthRow, 0, len(variants))
		for _, truth := range variants {
			if target.Locale != "" && truth.Locale != target.Locale {
				continue
			}
			matching = append(matching, truth)
		}
		if len(matching) > 0 {
			for _, truth := range matching {
				appendOnce(truth)
			}
			continue
		}
		if target.Locale == "" {
			if !seenFam[target.FaqID] {
				seenFam[target.FaqID] = true
				missingFamilies = append(missingFamilies, target.FaqID)
			}
			continue
		}
		if len(variants) > 0 {
			for _, truth := range variants {
				appendOnce(truth)
			}
			vk := target.FaqID + "\x00" + target.Locale
			if !seenVar[vk] {
				seenVar[vk] = true
				missingVariants = append(missingVariants, ProjectionTarget{DocumentID: target.FaqID, Locale: target.Locale})
			}
		} else if !seenFam[target.FaqID] {
			seenFam[target.FaqID] = true
			missingFamilies = append(missingFamilies, target.FaqID)
		}
	}
	drawingTextsByProject, e := loadDrawingTextsByProjectForFaqs(ctx, q, collectedFaqs)
	if e != nil {
		return nil, nil, nil, e
	}
	for _, truth := range collectedFaqs {
		drawingTexts := opts.DrawingTexts
		if len(drawingTexts) == 0 {
			drawingTexts = drawingTextsByProject[truth.ProjectID]
		}
		built, e := BuildAdminFaqChunksWithDrawings(truth, modelKey, drawingTexts)
		if e != nil {
			return nil, nil, nil, e
		}
		for _, c := range built {
			if !seenDocs[c.ChunkKey] {
				seenDocs[c.ChunkKey] = true
				chunks = append(chunks, c)
			}
		}
	}
	return chunks, missingFamilies, missingVariants, nil
}

// LoadAdminDocumentTargetChunks loads admin chunks plus missing document families and variants for the given targets.
func LoadAdminDocumentTargetChunks(ctx context.Context, q Queryer, targets []ProjectionTarget, modelKey string, opts ChunkOptions) (chunks []AdminChunkDocument, missingFamilies []string, missingVariants []ProjectionTarget, err error) {
	chunks = []AdminChunkDocument{}
	seenDocs := map[string]bool{}
	seenFam := map[string]bool{}
	seenVar := map[string]bool{}
	ids := make([]string, 0, len(targets))
	seenIDs := make(map[string]bool, len(targets))
	for _, target := range targets {
		if target.DocumentID == "" || seenIDs[target.DocumentID] {
			continue
		}
		seenIDs[target.DocumentID] = true
		ids = append(ids, target.DocumentID)
	}
	rowsByDocument := map[string][]TruthRow{}
	nonKdocDocs := map[string]bool{}
	if len(ids) > 0 {
		kindRows, ke := q.Query(ctx, `SELECT id, document_kind FROM documents WHERE id = ANY($1::text[])`, ids)
		if ke != nil {
			return nil, nil, nil, ke
		}
		for kindRows.Next() {
			var did, dk string
			if se := kindRows.Scan(&did, &dk); se != nil {
				kindRows.Close()
				return nil, nil, nil, se
			}
			if dk != "kdoc" {
				nonKdocDocs[did] = true
			}
		}
		if ke := kindRows.Err(); ke != nil {
			kindRows.Close()
			return nil, nil, nil, ke
		}
		kindRows.Close()

		rows, e := q.Query(ctx, truthSelect+` WHERE d.id = ANY($1::text[]) AND d.document_kind = 'kdoc' AND d.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY d.id, v.locale`, ids)
		if e != nil {
			return nil, nil, nil, e
		}
		for rows.Next() {
			var truth TruthRow
			if e := rows.Scan(&truth.DocumentID, &truth.ProjectID, &truth.SpaceID, &truth.OwnerUserID,
				&truth.Locale, &truth.EditorialState, &truth.Approved, &truth.Review,
				&truth.WCVersion, &truth.Title, &truth.Audience, &truth.Body, &truth.UpdatedAt); e != nil {
				rows.Close()
				return nil, nil, nil, e
			}
			rowsByDocument[truth.DocumentID] = append(rowsByDocument[truth.DocumentID], truth)
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, nil, nil, e
		}
		rows.Close()
	}
	var collectedDocs []TruthRow
	seenRows := map[string]bool{}
	appendOnce := func(truth TruthRow) {
		key := truth.DocumentID + "\x00" + truth.Locale
		if seenRows[key] {
			return
		}
		seenRows[key] = true
		collectedDocs = append(collectedDocs, truth)
	}
	for _, target := range targets {
		if nonKdocDocs[target.DocumentID] {
			continue
		}
		variants := rowsByDocument[target.DocumentID]
		matching := make([]TruthRow, 0, len(variants))
		for _, truth := range variants {
			if target.Locale != "" && truth.Locale != target.Locale {
				continue
			}
			matching = append(matching, truth)
		}
		if len(matching) > 0 {
			for _, truth := range matching {
				appendOnce(truth)
			}
			continue
		}
		if target.Locale == "" {
			if !seenFam[target.DocumentID] {
				seenFam[target.DocumentID] = true
				missingFamilies = append(missingFamilies, target.DocumentID)
			}
			continue
		}
		if len(variants) > 0 {
			for _, truth := range variants {
				appendOnce(truth)
			}
			vk := target.DocumentID + "\x00" + target.Locale
			if !seenVar[vk] {
				seenVar[vk] = true
				missingVariants = append(missingVariants, target)
			}
		} else if !seenFam[target.DocumentID] {
			seenFam[target.DocumentID] = true
			missingFamilies = append(missingFamilies, target.DocumentID)
		}
	}
	drawingTextsByProject, e := loadDrawingTextsByProjectForTruth(ctx, q, collectedDocs)
	if e != nil {
		return nil, nil, nil, e
	}
	for _, truth := range collectedDocs {
		docOpts := opts
		if loaded := drawingTextsByProject[truth.ProjectID]; len(loaded) > 0 && len(docOpts.DrawingTexts) == 0 {
			docOpts.DrawingTexts = loaded
		}
		built, e := BuildAdminDocumentChunks(truth, modelKey, docOpts)
		if e != nil {
			return nil, nil, nil, e
		}
		for _, c := range built {
			if !seenDocs[c.ChunkKey] {
				seenDocs[c.ChunkKey] = true
				chunks = append(chunks, c)
			}
		}
	}
	return chunks, missingFamilies, missingVariants, nil
}

// LoadAdminTargetChunks resolves changed targets for one admitted admin Core event
// and returns active chunks plus entity/variant deletion descriptors.
func LoadAdminTargetChunks(ctx context.Context, q Queryer, envelope ChangeEnvelope, modelKey string, opts ChunkOptions) (chunks []AdminChunkDocument, missingKind string, missingFamilies []string, missingVariants []ProjectionTarget, err error) {
	switch {
	case IsApiEventKind(envelope.Target.Kind):
		missingKind = "api_contract"
		targets := ResolveApiTargets(envelope)
		chunks, missingFamilies, err = LoadAdminAPITargetChunks(ctx, q, targets, modelKey)
		return chunks, missingKind, missingFamilies, nil, err

	case IsFaqEventKind(envelope.Target.Kind):
		missingKind = "faq"
		targets, e := ResolveFaqTargets(ctx, q, envelope)
		if e != nil {
			return nil, "", nil, nil, e
		}
		chunks, missingFamilies, missingVariants, err = LoadAdminFaqTargetChunks(ctx, q, targets, modelKey, opts)
		return chunks, missingKind, missingFamilies, missingVariants, err

	default:
		missingKind = "document"
		targets, e := ResolveTargets(ctx, q, envelope)
		if e != nil {
			return nil, "", nil, nil, e
		}
		chunks, missingFamilies, missingVariants, err = LoadAdminDocumentTargetChunks(ctx, q, targets, modelKey, opts)
		return chunks, missingKind, missingFamilies, missingVariants, err
	}
}
