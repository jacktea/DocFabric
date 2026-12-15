package source

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"gopkg.in/yaml.v3"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func jsonUnmarshal(raw []byte, target any) error { return json.Unmarshal(raw, target) }

// ResolveSnippet expands one pinned, exact approved Snippet revision.
//
// A Snippet revision only enters a Document when the operator can read the
// consuming Document, so the Project membership is already established; the
// pin itself must still be an approved revision of a Snippet of that Project
// and (when the Snippet has the requested Locale) of that Locale. Anything else
// is unavailable and the caller renders a neutral placeholder (ADR-061 D4).
func (l *Loader) ResolveSnippet(ctx context.Context, snippetID string, revision int64) (*transfer.SnippetContent, error) {
	var (
		locale string
		raw    []byte
		ok     bool
	)
	err := l.Q.QueryRow(ctx, `SELECT r.locale,r.body,(r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL)
 FROM snippet_revisions r JOIN snippets s ON s.id=r.snippet_id
 WHERE r.snippet_id=$1 AND r.revision_no=$2 AND s.project_id=$3`, snippetID, revision, l.ProjectID).
		Scan(&locale, &raw, &ok)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !ok) {
		return nil, errors.New("snippet revision is absent, foreign or unapproved")
	}
	if err != nil {
		return nil, err
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, fmt.Errorf("decode snippet body: %w", err)
	}
	rawBlocks, _ := body["content"].([]any)
	blocks := make([]map[string]any, 0, len(rawBlocks))
	for _, rawBlock := range rawBlocks {
		if block, ok := rawBlock.(map[string]any); ok {
			blocks = append(blocks, block)
		}
	}
	return &transfer.SnippetContent{SnippetID: snippetID, Revision: revision, Locale: locale, Blocks: blocks}, nil
}

// ResolveDocumentRef returns the exact approved target block when the operator
// may read the target Document right now. An unreadable, deleted or foreign
// target is an ordinary unavailability: no title, id or existence is disclosed.
func (l *Loader) ResolveDocumentRef(ctx context.Context, documentID, blockID string) (*transfer.DocumentRefContent, error) {
	if _, err := l.Document(ctx, documentID); err != nil {
		return nil, err
	}
	var title string
	var raw []byte
	var err error
	locale := strings.TrimSpace(l.Locale)
	if locale != "" {
		err = l.Q.QueryRow(ctx, `SELECT dr.title,dr.body
 FROM document_variants v
 JOIN document_revisions dr ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
 WHERE v.document_id=$1 AND v.locale=$2 AND v.deleted_at IS NULL`, documentID, locale).Scan(&title, &raw)
	} else {
		err = l.Q.QueryRow(ctx, `SELECT dr.title,dr.body
 FROM document_variants v
 JOIN document_revisions dr ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
 WHERE v.document_id=$1 AND v.deleted_at IS NULL
 ORDER BY v.locale COLLATE "C" ASC
 LIMIT 1`, documentID).Scan(&title, &raw)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNoApproved
	}
	if err != nil {
		return nil, err
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, fmt.Errorf("decode referenced body: %w", err)
	}
	blocks := collectBlocks(body["content"])
	var selected []map[string]any
	if strings.TrimSpace(blockID) == "" {
		selected = leadBlocks(blocks, 3)
	} else {
		node, lines := findBlock(blocks, blockID)
		if node == nil {
			return nil, errors.New("referenced block is missing")
		}
		// A paragraph excerpt narrows to the requested block; a section heading
		// keeps the whole following section so the excerpt stays meaningful.
		if kind, _ := node["type"].(string); kind == "heading" {
			selected = lines
		} else {
			selected = []map[string]any{node}
		}
	}
	if len(selected) == 0 {
		return nil, errors.New("referenced block has no content")
	}
	return &transfer.DocumentRefContent{DocumentID: documentID, DocumentTitle: title, BlockID: blockID, Blocks: selected}, nil
}

// collectBlocks flattens every block node in document order.
func collectBlocks(raw any) []map[string]any {
	list, _ := raw.([]any)
	out := make([]map[string]any, 0, len(list))
	var walk func(nodes []any)
	walk = func(nodes []any) {
		for _, item := range nodes {
			block, ok := item.(map[string]any)
			if !ok {
				continue
			}
			out = append(out, block)
			if children, ok := block["content"].([]any); ok {
				walk(children)
			}
		}
	}
	walk(list)
	return out
}

func leadBlocks(blocks []map[string]any, limit int) []map[string]any {
	var out []map[string]any
	for _, block := range blocks {
		if kind, _ := block["type"].(string); kind == "heading" && len(out) > 0 {
			break
		}
		out = append(out, block)
		if len(out) >= limit {
			break
		}
	}
	return out
}

// findBlock locates one block and, for a heading, the section it introduces.
func findBlock(blocks []map[string]any, blockID string) (map[string]any, []map[string]any) {
	for i, block := range blocks {
		id, _ := block["id"].(string)
		if id == blockID {
			return block, sectionFrom(blocks, i)
		}
		if children, ok := block["content"].([]any); ok && len(children) > 0 {
			if found, section := findBlock(collectBlocks(children), blockID); found != nil {
				return found, section
			}
		}
	}
	return nil, nil
}

// sectionFrom returns the heading plus following blocks until the next heading
// of the same or a higher level.
func sectionFrom(blocks []map[string]any, start int) []map[string]any {
	heading := blocks[start]
	level := headingLevel(heading)
	out := []map[string]any{heading}
	for _, block := range blocks[start+1:] {
		if kind, _ := block["type"].(string); kind == "heading" && headingLevel(block) <= level {
			break
		}
		out = append(out, block)
	}
	return out
}

func headingLevel(block map[string]any) int {
	attrs, _ := block["attrs"].(map[string]any)
	switch level := attrs["level"].(type) {
	case int:
		return level
	case float64:
		return int(level)
	case json.Number:
		if value, err := level.Int64(); err == nil {
			return int(value)
		}
	}
	return 1
}

// ResolveAsset reads one current Asset version of this Project. Assets of
// another Project are masked exactly like a missing identity.
func (l *Loader) ResolveAsset(ctx context.Context, assetID string) (*transfer.ExportAsset, error) {
	var (
		name, defaultAlt, mediaType, sha, key string
		size                                  int64
	)
	err := l.Q.QueryRow(ctx, `SELECT a.name,a.default_alt_text,v.media_type,v.byte_size,v.sha256,v.object_key
 FROM asset_versions v JOIN assets a ON a.id=v.asset_id
 WHERE v.asset_id=$1 AND a.project_id=$2
   AND v.version=(SELECT max(version) FROM asset_versions WHERE asset_id=$1)`,
		assetID, l.ProjectID).Scan(&name, &defaultAlt, &mediaType, &size, &sha, &key)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errors.New("asset is absent or foreign")
	}
	if err != nil {
		return nil, err
	}
	asset := &transfer.ExportAsset{
		AssetID:        assetID,
		Filename:       name,
		MediaType:      mediaType,
		ByteSize:       size,
		DefaultAltText: defaultAlt,
	}
	if l.MetadataOnly {
		asset.MetadataOnly = true
		return asset, nil
	}
	if l.Store == nil {
		return nil, errors.New("object storage unavailable")
	}
	if l.LazyAssets {
		if getter, ok := l.Store.(streamObjectGetter); ok {
			if statter, hasStat := l.Store.(objectMetaStatter); hasStat {
				_, statSize, statErr := statter.StatMeta(ctx, key)
				if statErr != nil {
					return nil, statErr
				}
				if statSize != size {
					return nil, fmt.Errorf("asset %s bytes differ from committed metadata", assetID)
				}
				storeKey := key
				wantSize := size
				wantSHA := sha
				assetIDCopy := assetID
				asset.ObjectKey = storeKey
				asset.SHA256 = wantSHA
				asset.OpenStream = func(streamCtx context.Context) (io.ReadCloser, error) {
					rc, err := getter.GetStream(streamCtx, storeKey, 0)
					if err != nil {
						return nil, err
					}
					return &verifyingStreamReader{
						rc:       rc,
						hasher:   sha256.New(),
						wantSize: wantSize,
						wantSHA:  wantSHA,
						label:    "asset " + assetIDCopy,
					}, nil
				}
				return asset, nil
			}
		}
	}
	data, err := l.Store.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) != size {
		return nil, fmt.Errorf("asset %s bytes differ from committed metadata", assetID)
	}
	if transfer.SHA256Hex(data) != sha {
		return nil, fmt.Errorf("asset %s bytes differ from committed sha256", assetID)
	}
	asset.Data = data
	return asset, nil
}

type streamObjectGetter interface {
	GetStream(ctx context.Context, key string, limit int64) (io.ReadCloser, error)
}

type objectMetaStatter interface {
	StatMeta(ctx context.Context, key string) (string, int64, error)
}

type verifyingStreamReader struct {
	rc       io.ReadCloser
	hasher   hash.Hash
	read     int64
	wantSize int64
	wantSHA  string
	label    string
}

func (v *verifyingStreamReader) Read(p []byte) (int, error) {
	n, err := v.rc.Read(p)
	if n > 0 {
		v.read += int64(n)
		_, _ = v.hasher.Write(p[:n])
		if v.wantSize >= 0 && v.read > v.wantSize {
			return 0, fmt.Errorf("%s bytes exceed committed size", v.label)
		}
	}
	if err == io.EOF {
		if v.wantSize >= 0 && v.read != v.wantSize {
			return 0, fmt.Errorf("%s bytes differ from committed metadata", v.label)
		}
		if v.wantSHA != "" {
			if hex.EncodeToString(v.hasher.Sum(nil)) != v.wantSHA {
				return 0, fmt.Errorf("%s bytes differ from committed sha256", v.label)
			}
		}
	}
	return n, err
}

func (v *verifyingStreamReader) Close() error {
	return v.rc.Close()
}

// ResolveDrawing reads one immutable drawing revision (SVG, optional PNG,
// and ViewSchema JSON) belonging to this Project. Drawings from another Project
// are masked exactly like missing ones.
func (l *Loader) ResolveDrawing(ctx context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
	if strings.TrimSpace(drawingID) == "" || version < 1 {
		return nil, errors.New("drawing reference is invalid")
	}
	var (
		title, schemaKey, schemaSha, svgKey, svgSha string
		schemaSize, svgSize                         int64
		pngKey, pngSha                              *string
		pngSize                                     *int64
		widthPx, heightPx                           int
	)
	err := l.Q.QueryRow(ctx, `SELECT d.title,
 dr.schema_object_key, dr.schema_sha256, dr.schema_byte_size,
 dr.svg_object_key, dr.svg_sha256, dr.svg_byte_size,
 dr.png_object_key, dr.png_sha256, dr.png_byte_size,
 dr.width_px, dr.height_px
 FROM drawing_revisions dr
 JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
 WHERE dr.drawing_id=$1 AND dr.version=$2 AND dr.project_id=$3`,
		drawingID, version, l.ProjectID).
		Scan(&title, &schemaKey, &schemaSha, &schemaSize,
			&svgKey, &svgSha, &svgSize,
			&pngKey, &pngSha, &pngSize,
			&widthPx, &heightPx)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errors.New("drawing revision is absent or foreign")
	}
	if err != nil {
		return nil, err
	}
	if l.MetadataOnly {
		return &transfer.ExportDrawing{
			DrawingID: drawingID, Version: version, Title: title,
			WidthPx: widthPx, HeightPx: heightPx,
			ZipSvgPath:   transfer.DrawingZipSvgPath(drawingID, version),
			MetadataOnly: true,
		}, nil
	}
	if l.Store == nil {
		return nil, errors.New("object storage unavailable")
	}

	verifyBytes := func(key, wantSha string, wantSize int64) []byte {
		if key == "" {
			return nil
		}
		raw, getErr := l.Store.Get(ctx, key)
		if getErr != nil || int64(len(raw)) != wantSize {
			return nil
		}
		if wantSha != "" {
			sum := sha256.Sum256(raw)
			if hex.EncodeToString(sum[:]) != wantSha {
				return nil
			}
		}
		return raw
	}

	svgData := verifyBytes(svgKey, svgSha, svgSize)
	var pngData []byte
	if pngKey != nil && pngSha != nil && pngSize != nil {
		pngData = verifyBytes(*pngKey, *pngSha, *pngSize)
	}
	schemaData := verifyBytes(schemaKey, schemaSha, schemaSize)
	if len(svgData) == 0 && len(pngData) == 0 {
		return nil, fmt.Errorf("drawing %s v%d objects unavailable or corrupt", drawingID, version)
	}

	return &transfer.ExportDrawing{
		DrawingID:  drawingID,
		Version:    version,
		Title:      title,
		WidthPx:    widthPx,
		HeightPx:   heightPx,
		SvgData:    svgData,
		PngData:    pngData,
		SchemaData: schemaData,
		ZipSvgPath: transfer.DrawingZipSvgPath(drawingID, version),
	}, nil
}

// ResolveMermaid returns a browser-rendered light-theme PNG cached for this
// Project and canonical Mermaid source SHA-256, or nil on cache miss.
func (l *Loader) ResolveMermaid(ctx context.Context, codeSha256 string) (*transfer.MermaidRender, error) {
	if l.MetadataOnly {
		// The Markdown export renders the Mermaid source itself; only the
		// ZIP and DOCX writers need the cached PNG.
		return nil, nil
	}
	if l.Store == nil || strings.TrimSpace(codeSha256) == "" {
		return nil, nil
	}
	var (
		key, mediaType string
		size           int64
		wPx, hPx       int
	)
	err := l.Q.QueryRow(ctx, `SELECT object_key,media_type,byte_size,width_px,height_px
 FROM mermaid_render_cache
 WHERE project_id=$1 AND code_sha256=$2`, l.ProjectID, codeSha256).
		Scan(&key, &mediaType, &size, &wPx, &hPx)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	data, err := l.Store.Get(ctx, key)
	if err != nil || int64(len(data)) != size {
		return nil, nil
	}
	return &transfer.MermaidRender{
		CodeSha256: codeSha256,
		MediaType:  mediaType,
		ByteSize:   size,
		WidthPx:    wPx,
		HeightPx:   hPx,
		Data:       data,
	}, nil
}

// ResolveUser maps a mention to the subject display name.
func (l *Loader) ResolveUser(ctx context.Context, userID string) (string, bool) {
	var name string
	if err := l.Q.QueryRow(ctx, `SELECT display_name FROM users WHERE id=$1`, userID).Scan(&name); err != nil {
		return "", false
	}
	return name, true
}

// maxCachedAPIDocumentBytes bounds one cached OpenAPI YAML. A larger document
// still yields its definition title; the operation lookup degrades instead of
// holding an unbounded raw payload for the whole export.
const maxCachedAPIDocumentBytes = 8 << 20

type transferOperationLocation struct {
	path   string
	method string
}

type apiDocumentCache struct {
	title string
	ops   map[string]transferOperationLocation
}

// ResolveAPI supplies the API reference card metadata from the newest imported
// revision of an API definition of this Project. Unknown operations degrade to
// the definition title instead of failing the export.
func (l *Loader) ResolveAPI(ctx context.Context, apiDefinitionID, operationID string) (*transfer.APIRefInfo, bool) {
	cacheKey := apiDefinitionID + "\x00" + operationID
	l.apiMu.Lock()
	if cached, ok := l.apiRefs[cacheKey]; ok {
		l.apiMu.Unlock()
		return cached, true
	}
	l.apiMu.Unlock()

	doc, ok := l.loadAPIDocumentCache(ctx, apiDefinitionID)
	if !ok {
		return nil, false
	}
	info := &transfer.APIRefInfo{APIDefinitionID: apiDefinitionID, Title: doc.title, OperationID: operationID}
	if operationID != "" {
		if loc, found := doc.ops[operationID]; found {
			info.Path, info.Method = loc.path, loc.method
		}
	}
	l.apiMu.Lock()
	if l.apiRefs == nil {
		l.apiRefs = make(map[string]*transfer.APIRefInfo)
	}
	l.apiRefs[cacheKey] = info
	l.apiMu.Unlock()
	return info, true
}

// loadAPIDocumentCache reads and parses the newest OpenAPI document of one
// definition at most once per Loader.
func (l *Loader) loadAPIDocumentCache(ctx context.Context, apiDefinitionID string) (*apiDocumentCache, bool) {
	l.apiMu.Lock()
	if cached, ok := l.apiDocs[apiDefinitionID]; ok {
		l.apiMu.Unlock()
		return cached, true
	}
	l.apiMu.Unlock()

	var title string
	var raw []byte
	err := l.Q.QueryRow(ctx, `SELECT d.name,r.document
 FROM api_definition_revisions r JOIN api_definitions d ON d.id=r.api_definition_id
 WHERE r.api_definition_id=$1 AND d.project_id=$2
 ORDER BY r.revision_no DESC LIMIT 1`, apiDefinitionID, l.ProjectID).Scan(&title, &raw)
	if err != nil {
		return nil, false
	}
	doc := &apiDocumentCache{title: title, ops: map[string]transferOperationLocation{}}
	if len(raw) <= maxCachedAPIDocumentBytes {
		doc.ops = lookupOperations(raw)
	}
	l.apiMu.Lock()
	if l.apiDocs == nil {
		l.apiDocs = make(map[string]*apiDocumentCache)
	}
	l.apiDocs[apiDefinitionID] = doc
	l.apiMu.Unlock()
	return doc, true
}

// lookupOperations parses one OpenAPI document (JSON or YAML) into the
// operationId -> path/method index shared by every apiRef in this export.
func lookupOperations(raw []byte) map[string]transferOperationLocation {
	ops := map[string]transferOperationLocation{}
	var document map[string]any
	if err := yaml.Unmarshal(raw, &document); err != nil {
		return ops
	}
	paths, _ := document["paths"].(map[string]any)
	keys := make([]string, 0, len(paths))
	for path := range paths {
		keys = append(keys, path)
	}
	sort.Strings(keys)
	for _, path := range keys {
		item, _ := paths[path].(map[string]any)
		for method, rawOperation := range item {
			operation, _ := rawOperation.(map[string]any)
			if id, _ := operation["operationId"].(string); id != "" {
				// Keep the first deterministic (sorted path, map method) match
				// identical to the previous single-operation lookup semantics.
				if _, exists := ops[id]; !exists {
					ops[id] = transferOperationLocation{path: path, method: strings.ToUpper(method)}
				}
			}
		}
	}
	return ops
}

// lookupOperation finds the path template and HTTP method of one operationId.
// It keeps the historical single-operation helper for callers/tests while the
// Loader itself builds the full index once per definition.
func lookupOperation(raw []byte, operationID string) (string, string, bool) {
	loc, ok := lookupOperations(raw)[operationID]
	if !ok {
		return "", "", false
	}
	return loc.path, loc.method, true
}
