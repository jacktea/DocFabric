package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/oapi-codegen/nullable"
)

// preparedKDocBody holds pre-validated KDoc V1 body data, canonical digests,
// wire-ready compact JSON, and single-pass extracted references computed
// strictly outside any database transaction.
type preparedKDocBody struct {
	BodySHA256      string
	CompactKDocJSON []byte
	KDocBody        coreapi.KDoc
	InlineDocIDs    []string
	HasInlineLinks  bool
	DocumentRefIDs  []string
	SnippetRefs     []snippetOccurrence
	AssetRefIDs     []string // always non-nil, sorted (COLLATE "C")
	DrawingRefs     []string // always non-nil, sorted by (drawingId COLLATE "C", version ASC) as "id:version"
}

func (p *preparedKDocBody) precomputedWCMetaHeader() string {
	return p.BodySHA256 + "|" + strings.Join(p.AssetRefIDs, ",") + "|" + strings.Join(p.DrawingRefs, ",")
}

type preparedSaveWorkingCopy struct {
	Title                    string
	Audience                 coreapi.Audience
	ExpectedApprovedRevision nullable.Nullable[coreapi.NullableRevisionNumber]
	Body                     preparedKDocBody
}

type drawingRefKey struct {
	drawingID string
	version   int64
}

type snippetRefKey struct {
	id       string
	revision int
}

type workingCopyDigestEnvelope struct {
	ApprovedRevision   nullable.Nullable[coreapi.NullableRevisionNumber] `json:"approvedRevision"`
	Audience           coreapi.Audience                                  `json:"audience"`
	Body               json.RawMessage                                   `json:"body"`
	DocumentId         coreapi.Id                                        `json:"documentId"`
	Locale             coreapi.Locale                                    `json:"locale"`
	Title              coreapi.Name                                      `json:"title"`
	WorkingCopyVersion coreapi.VersionToken                              `json:"workingCopyVersion"`
}

type pgKDocTopEnvelope struct {
	Content json.RawMessage `json:"content"`
	Schema  any             `json:"schema"`
	Type    any             `json:"type"`
	Version any             `json:"version"`
}

func isBodyValidationError(err *DomainError) bool {
	return err != nil && err.Code == "VALIDATION_FAILED" && len(err.Fields) == 1 && err.Fields[0].Pointer == "/body"
}

// parseAndPrepareSaveWorkingCopyBody decodes a REST PUT /draft payload once,
// validates all fields + formal KDoc V1 + duplicate block IDs, computes PG
// canonical body_sha256, extracts all references in a single tree pass, and
// builds wire-ready KDoc bytes without opening a DB transaction.
func parseAndPrepareSaveWorkingCopyBody(body map[string]json.RawMessage, inlineDocumentLinks bool) (*preparedSaveWorkingCopy, *DomainError) {
	required := []string{"title", "audience", "body", "expectedApprovedRevision"}
	for _, key := range required {
		if _, ok := body[key]; !ok {
			return nil, domainInvalid("/" + key)
		}
	}
	for key := range body {
		if !slices.Contains(required, key) {
			return nil, domainInvalid("")
		}
	}
	title := field(body, "title")
	if title == "" {
		return nil, domainInvalid("/title")
	}
	audience := field(body, "audience")
	if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, audience) {
		return nil, domainInvalid("/audience")
	}
	rawExpected := body["expectedApprovedRevision"]
	expected := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if string(rawExpected) != "null" {
		var number int64
		if json.Unmarshal(rawExpected, &number) != nil || number < 1 || number > 9007199254740991 {
			return nil, domainInvalid("/expectedApprovedRevision")
		}
		expected = nullable.NewNullableWithValue(int(number))
	}

	var parsedBody any
	if json.Unmarshal(body["body"], &parsedBody) != nil {
		return nil, domainInvalid("/body")
	}
	preparedBody, dErr := prepareKDocBody(parsedBody, inlineDocumentLinks, "/body")
	if dErr != nil {
		return nil, dErr
	}
	return &preparedSaveWorkingCopy{
		Title:                    title,
		Audience:                 coreapi.Audience(audience),
		ExpectedApprovedRevision: expected,
		Body:                     *preparedBody,
	}, nil
}

// prepareKDocBody validates a decoded KDoc tree, computes its PG-canonical SHA-256,
// extracts all referenced entities in a single recursive walk, and constructs
// wire-ready KDoc bytes matching PostgreSQL jsonb + Go encoding/json round-trip.
func prepareKDocBody(body any, inlineDocumentLinks bool, pointer string) (*preparedKDocBody, *DomainError) {
	if pointer == "" {
		pointer = "/body"
	}
	normalized := normalizeKDoc(body)
	if verdict, _ := documentValidator.Validate(normalized); verdict != kdoc.VerdictValid {
		return nil, domainInvalid(pointer)
	}
	docMap, ok := normalized.(map[string]any)
	if !ok {
		return nil, domainInvalid(pointer)
	}

	refs := extractKDocReferences(docMap)
	if !inlineDocumentLinks && refs.HasInlineLinks {
		return nil, domainInvalid(pointer)
	}

	hasher := sha256.New()
	if err := writePGJSONValue(hasher, docMap, true, false); err != nil {
		return nil, domainInvalid(pointer)
	}
	bodySHA256 := hex.EncodeToString(hasher.Sum(nil))

	contentSlice, _ := docMap["content"].([]any)
	blocks := make([]coreapi.KDocBlock, len(contentSlice))

	var wireBuf bytes.Buffer
	wireBuf.WriteString(`{"content":[`)
	var blockBuf bytes.Buffer
	for i, elem := range contentSlice {
		if i > 0 {
			wireBuf.WriteByte(',')
		}
		blockBuf.Reset()
		if err := writePGJSONValue(&blockBuf, elem, false, true); err != nil {
			return nil, domainInvalid(pointer)
		}
		rawBlock := append([]byte(nil), blockBuf.Bytes()...)
		if err := blocks[i].UnmarshalJSON(rawBlock); err != nil {
			return nil, domainInvalid(pointer)
		}
		wireBuf.Write(rawBlock)
	}
	wireBuf.WriteString(`],"schema":`)
	if err := writePGJSONValue(&wireBuf, docMap["schema"], false, true); err != nil {
		return nil, domainInvalid(pointer)
	}
	wireBuf.WriteString(`,"type":`)
	if err := writePGJSONValue(&wireBuf, docMap["type"], false, true); err != nil {
		return nil, domainInvalid(pointer)
	}
	wireBuf.WriteString(`,"version":`)
	if err := writePGJSONValue(&wireBuf, docMap["version"], false, true); err != nil {
		return nil, domainInvalid(pointer)
	}
	wireBuf.WriteByte('}')

	return &preparedKDocBody{
		BodySHA256:      bodySHA256,
		CompactKDocJSON: wireBuf.Bytes(),
		KDocBody: coreapi.KDoc{
			Content: blocks,
			Schema:  docMap["schema"],
			Type:    docMap["type"],
			Version: docMap["version"],
		},
		InlineDocIDs:   refs.InlineDocIDs,
		HasInlineLinks: refs.HasInlineLinks,
		DocumentRefIDs: refs.DocumentRefIDs,
		SnippetRefs:    refs.SnippetRefs,
		AssetRefIDs:    refs.AssetRefIDs,
		DrawingRefs:    refs.DrawingRefs,
	}, nil
}

type extractedKDocRefs struct {
	InlineDocIDs   []string
	HasInlineLinks bool
	DocumentRefIDs []string
	SnippetRefs    []snippetOccurrence
	AssetRefIDs    []string
	DrawingRefs    []string
}

func extractKDocReferences(root map[string]any) extractedKDocRefs {
	inlineSet := make(map[string]struct{})
	docRefSet := make(map[string]struct{})
	snippetSet := make(map[snippetRefKey]struct{})
	assetSet := make(map[string]struct{})
	drawingSet := make(map[drawingRefKey]struct{})

	var out extractedKDocRefs
	var walk func(v any)
	walk = func(v any) {
		switch typed := v.(type) {
		case map[string]any:
			if assetID, ok := typed["assetId"].(string); ok && idPattern.MatchString(assetID) {
				if _, exists := assetSet[assetID]; !exists {
					assetSet[assetID] = struct{}{}
					out.AssetRefIDs = append(out.AssetRefIDs, assetID)
				}
			}
			if drawingID, ok := typed["drawingId"].(string); ok && idPattern.MatchString(drawingID) {
				if ver, okVer := kdocSafeInt64(typed["version"]); okVer {
					key := drawingRefKey{drawingID: drawingID, version: ver}
					drawingSet[key] = struct{}{}
				}
			}
			if nodeType, _ := typed["type"].(string); nodeType == "snippetRef" {
				if attrs, ok := typed["attrs"].(map[string]any); ok {
					sid, _ := attrs["snippetId"].(string)
					rev, _ := kdocSafeInt64(attrs["revision"])
					key := snippetRefKey{id: sid, revision: int(rev)}
					if _, exists := snippetSet[key]; !exists {
						snippetSet[key] = struct{}{}
						out.SnippetRefs = append(out.SnippetRefs, snippetOccurrence{id: sid, revision: int(rev)})
					}
				}
			} else if nodeType == "documentRef" {
				if attrs, ok := typed["attrs"].(map[string]any); ok {
					if did, ok := attrs["documentId"].(string); ok && did != "" {
						if _, exists := docRefSet[did]; !exists {
							docRefSet[did] = struct{}{}
							out.DocumentRefIDs = append(out.DocumentRefIDs, did)
						}
					}
				}
			}

			sourceBlockID, _ := typed["id"].(string)
			if sourceBlockID != "" {
				if content, ok := typed["content"].([]any); ok {
					for _, child := range content {
						textNode, okText := child.(map[string]any)
						if !okText {
							continue
						}
						marks, okMarks := textNode["marks"].([]any)
						if !okMarks {
							continue
						}
						for _, rawMark := range marks {
							mark, okMark := rawMark.(map[string]any)
							if !okMark || mark["type"] != "documentLink" {
								continue
							}
							attrs, _ := mark["attrs"].(map[string]any)
							occID, _ := attrs["occurrenceId"].(string)
							if occID != "" {
								out.HasInlineLinks = true
								docID, _ := attrs["documentId"].(string)
								if _, exists := inlineSet[docID]; !exists {
									inlineSet[docID] = struct{}{}
									out.InlineDocIDs = append(out.InlineDocIDs, docID)
								}
							}
							break
						}
					}
				}
			}

			for _, childVal := range typed {
				walk(childVal)
			}
		case []any:
			for _, item := range typed {
				walk(item)
			}
		case []map[string]any:
			for _, item := range typed {
				walk(item)
			}
		}
	}
	walk(root)

	if out.AssetRefIDs == nil {
		out.AssetRefIDs = []string{}
	} else {
		slices.Sort(out.AssetRefIDs)
	}

	if len(drawingSet) == 0 {
		out.DrawingRefs = []string{}
	} else {
		keys := make([]drawingRefKey, 0, len(drawingSet))
		for key := range drawingSet {
			keys = append(keys, key)
		}
		sort.Slice(keys, func(i, j int) bool {
			if keys[i].drawingID != keys[j].drawingID {
				return keys[i].drawingID < keys[j].drawingID
			}
			return keys[i].version < keys[j].version
		})
		out.DrawingRefs = make([]string, len(keys))
		for i, key := range keys {
			out.DrawingRefs[i] = key.drawingID + ":" + strconv.FormatInt(key.version, 10)
		}
	}
	return out
}

func kdocSafeInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		if n >= 1 && n <= 9007199254740991 && n == math.Trunc(n) {
			return int64(n), true
		}
	case int:
		if n >= 1 {
			return int64(n), true
		}
	case int64:
		if n >= 1 && n <= 9007199254740991 {
			return n, true
		}
	case json.Number:
		parsed, err := n.Int64()
		if err == nil && parsed >= 1 && parsed <= 9007199254740991 {
			return parsed, true
		}
	}
	return 0, false
}

// writePGJSONValue serializes a JSON value using PostgreSQL jsonb's key ordering
// (length ASC, then C/UTF-8 byte order ASC) and scalar formatting. When pretty
// is true and escapeHTML is false, output matches PostgreSQL `jsonb::text` byte-for-byte.
// When pretty is false and escapeHTML is true, output matches a PG jsonb block
// round-tripped through Go `json.Marshal(coreapi.KDocBlock)` byte-for-byte.
func writePGJSONValue(w io.Writer, val any, pretty bool, escapeHTML bool) error {
	switch typed := val.(type) {
	case nil:
		_, err := io.WriteString(w, "null")
		return err
	case bool:
		if typed {
			_, err := io.WriteString(w, "true")
			return err
		}
		_, err := io.WriteString(w, "false")
		return err
	case string:
		return writePGJSONString(w, typed, escapeHTML)
	case float64:
		if math.IsNaN(typed) || math.IsInf(typed, 0) {
			return fmt.Errorf("non-finite float64 JSON value")
		}
		if typed == 0 {
			_, err := io.WriteString(w, "0")
			return err
		}
		if typed == math.Trunc(typed) && typed >= -9007199254740991 && typed <= 9007199254740991 {
			_, err := io.WriteString(w, strconv.FormatInt(int64(typed), 10))
			return err
		}
		_, err := io.WriteString(w, strconv.FormatFloat(typed, 'f', -1, 64))
		return err
	case int:
		_, err := io.WriteString(w, strconv.Itoa(typed))
		return err
	case int64:
		_, err := io.WriteString(w, strconv.FormatInt(typed, 10))
		return err
	case json.Number:
		_, err := io.WriteString(w, typed.String())
		return err
	case []any:
		if _, err := io.WriteString(w, "["); err != nil {
			return err
		}
		for i, item := range typed {
			if i > 0 {
				sep := ","
				if pretty {
					sep = ", "
				}
				if _, err := io.WriteString(w, sep); err != nil {
					return err
				}
			}
			if err := writePGJSONValue(w, item, pretty, escapeHTML); err != nil {
				return err
			}
		}
		_, err := io.WriteString(w, "]")
		return err
	case []map[string]any:
		if _, err := io.WriteString(w, "["); err != nil {
			return err
		}
		for i, item := range typed {
			if i > 0 {
				sep := ","
				if pretty {
					sep = ", "
				}
				if _, err := io.WriteString(w, sep); err != nil {
					return err
				}
			}
			if err := writePGJSONValue(w, item, pretty, escapeHTML); err != nil {
				return err
			}
		}
		_, err := io.WriteString(w, "]")
		return err
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for k := range typed {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			if len(keys[i]) != len(keys[j]) {
				return len(keys[i]) < len(keys[j])
			}
			return keys[i] < keys[j]
		})
		if _, err := io.WriteString(w, "{"); err != nil {
			return err
		}
		for i, k := range keys {
			if i > 0 {
				sep := ","
				if pretty {
					sep = ", "
				}
				if _, err := io.WriteString(w, sep); err != nil {
					return err
				}
			}
			if err := writePGJSONString(w, k, escapeHTML); err != nil {
				return err
			}
			colon := ":"
			if pretty {
				colon = ": "
			}
			if _, err := io.WriteString(w, colon); err != nil {
				return err
			}
			if err := writePGJSONValue(w, typed[k], pretty, escapeHTML); err != nil {
				return err
			}
		}
		_, err := io.WriteString(w, "}")
		return err
	default:
		return fmt.Errorf("unsupported JSON value type %T", val)
	}
}

const lowerHexDigits = "0123456789abcdef"

func writePGJSONString(w io.Writer, s string, escapeHTML bool) error {
	if _, err := io.WriteString(w, `"`); err != nil {
		return err
	}
	start := 0
	for i := 0; i < len(s); {
		b := s[i]
		if b < utf8.RuneSelf {
			var esc string
			switch b {
			case '"':
				esc = `\"`
			case '\\':
				esc = `\\`
			case '\b':
				esc = `\b`
			case '\f':
				esc = `\f`
			case '\n':
				esc = `\n`
			case '\r':
				esc = `\r`
			case '\t':
				esc = `\t`
			case '<':
				if escapeHTML {
					esc = `\u003c`
				}
			case '>':
				if escapeHTML {
					esc = `\u003e`
				}
			case '&':
				if escapeHTML {
					esc = `\u0026`
				}
			default:
				if b < 0x20 {
					if start < i {
						if _, err := io.WriteString(w, s[start:i]); err != nil {
							return err
						}
					}
					var hexBuf [6]byte
					hexBuf[0] = '\\'
					hexBuf[1] = 'u'
					hexBuf[2] = '0'
					hexBuf[3] = '0'
					hexBuf[4] = lowerHexDigits[b>>4]
					hexBuf[5] = lowerHexDigits[b&0x0f]
					if _, err := w.Write(hexBuf[:]); err != nil {
						return err
					}
					i++
					start = i
					continue
				}
			}
			if esc != "" {
				if start < i {
					if _, err := io.WriteString(w, s[start:i]); err != nil {
						return err
					}
				}
				if _, err := io.WriteString(w, esc); err != nil {
					return err
				}
				i++
				start = i
				continue
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if escapeHTML && (r == '\u2028' || r == '\u2029') {
			if start < i {
				if _, err := io.WriteString(w, s[start:i]); err != nil {
					return err
				}
			}
			esc := `\u2028`
			if r == '\u2029' {
				esc = `\u2029`
			}
			if _, err := io.WriteString(w, esc); err != nil {
				return err
			}
			i += size
			start = i
			continue
		}
		i += size
	}
	if start < len(s) {
		if _, err := io.WriteString(w, s[start:]); err != nil {
			return err
		}
	}
	_, err := io.WriteString(w, `"`)
	return err
}

func nullableApprovedRevision(approved *int) nullable.Nullable[coreapi.NullableRevisionNumber] {
	out := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if approved != nil {
		out = nullable.NewNullableWithValue(*approved)
	}
	return out
}

func workingCopyVersionFromKDocJSON(
	nonce, principal, role string,
	approved nullable.Nullable[coreapi.NullableRevisionNumber],
	audience coreapi.Audience,
	compactKDocJSON []byte,
	docID, locale, title string,
) (coreapi.VersionToken, error) {
	env := workingCopyDigestEnvelope{
		ApprovedRevision:   approved,
		Audience:           audience,
		Body:               json.RawMessage(compactKDocJSON),
		DocumentId:         docID,
		Locale:             locale,
		Title:              title,
		WorkingCopyVersion: "",
	}
	b, err := json.Marshal(env)
	if err != nil {
		return "", err
	}
	return digest(nonce + "|" + principal + "|" + role + "|" + string(b)), nil
}

func workingCopyVersionFromPGBytes(
	nonce, principal, role string,
	approved nullable.Nullable[coreapi.NullableRevisionNumber],
	audience coreapi.Audience,
	pgBody []byte,
	docID, locale, title string,
) (coreapi.VersionToken, error) {
	var top pgKDocTopEnvelope
	if err := json.Unmarshal(pgBody, &top); err != nil {
		return "", err
	}
	var compactKDoc []byte
	var err error
	if top.Content != nil && top.Schema != nil && top.Type != nil && top.Version != nil {
		compactKDoc, err = json.Marshal(top)
	} else {
		var body coreapi.EditorialKDoc
		if err = json.Unmarshal(pgBody, &body); err != nil {
			return "", err
		}
		compactKDoc, err = json.Marshal(body)
	}
	if err != nil {
		return "", err
	}
	return workingCopyVersionFromKDocJSON(nonce, principal, role, approved, audience, compactKDoc, docID, locale, title)
}

func validateInlineDocumentTargetIDsTx(ctx context.Context, tx pgx.Tx, principal, project string, docIDs []string, pointer string) error {
	if len(docIDs) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(docIDs))
	unique := make([]string, 0, len(docIDs))
	for _, docID := range docIDs {
		if !idPattern.MatchString(docID) {
			return domainInvalid(pointer)
		}
		if _, dup := seen[docID]; !dup {
			seen[docID] = struct{}{}
			unique = append(unique, docID)
		}
	}
	rows, err := tx.Query(ctx, selectDocument+" WHERE d.id = ANY($1) AND d.project_id=$3 AND d.deleted_at IS NULL", unique, principal, project)
	if err != nil {
		return err
	}
	defer rows.Close()
	found := make(map[string]struct{}, len(unique))
	for rows.Next() {
		row, scanErr := scanDocument(rows)
		if scanErr != nil {
			return scanErr
		}
		found[row.id] = struct{}{}
		if row.role() == "" {
			return domainInvalid(pointer)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range unique {
		if _, ok := found[id]; !ok {
			return domainInvalid(pointer)
		}
	}
	return nil
}

func validateSnippetRefsListTx(ctx context.Context, tx pgx.Tx, project, locale string, refs []snippetOccurrence, pointer string) error {
	if len(refs) == 0 {
		return nil
	}
	ids := make([]string, len(refs))
	revs := make([]int64, len(refs))
	for i, ref := range refs {
		ids[i] = ref.id
		revs[i] = int64(ref.revision)
	}
	var allValid bool
	err := tx.QueryRow(ctx, `SELECT NOT EXISTS (
		SELECT 1 FROM unnest($1::text[], $2::bigint[]) AS refs(snippet_id, revision)
		WHERE NOT EXISTS (
			SELECT 1 FROM snippets sn JOIN snippet_revisions r ON r.snippet_id = sn.id
			WHERE sn.id = refs.snippet_id AND sn.project_id = $3
			  AND r.revision_no = refs.revision AND r.locale = $4
			  AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL
		)
	)`, ids, revs, project, locale).Scan(&allValid)
	if err != nil {
		return err
	}
	if !allValid {
		return domainInvalid(pointer)
	}
	return nil
}

type workingCopyPersistParams struct {
	DocumentID       string
	Locale           string
	Principal        string
	Role             string
	OrganizationID   string
	Document         documentRow
	CurrentTitle     string
	CurrentAudience  string
	OldHasUnapproved bool
	Approved         nullable.Nullable[coreapi.NullableRevisionNumber]
	NewTitle         string
	NewAudience      coreapi.Audience
	PreparedBody     *preparedKDocBody
}

func persistWorkingCopyAndETagsTx(ctx context.Context, tx pgx.Tx, p workingCopyPersistParams) (coreapi.WorkingCopy, string, string, error) {
	var zero coreapi.WorkingCopy
	newVersionNonce := randomSecretToken()
	var newHasUnapproved bool
	if err := tx.QueryRow(ctx, `WITH _ctx AS (
 SELECT set_config('docfabric.precomputed_wc_meta', $10, true)
)
UPDATE document_working_copies
SET version=$3,title=$4,audience=$5,body=$6,body_sha256=$7,asset_ref_ids=$8,drawing_refs=$9,updated_at=clock_timestamp()
FROM _ctx
WHERE document_id=$1 AND locale=$2
RETURNING has_unapproved_changes`,
		p.DocumentID, p.Locale, newVersionNonce, p.NewTitle, string(p.NewAudience),
		p.PreparedBody.CompactKDocJSON, p.PreparedBody.BodySHA256,
		p.PreparedBody.AssetRefIDs, p.PreparedBody.DrawingRefs,
		p.PreparedBody.precomputedWCMetaHeader()).Scan(&newHasUnapproved); err != nil {
		return zero, "", "", err
	}

	var docETag, govETag string
	if p.NewTitle != p.CurrentTitle || string(p.NewAudience) != p.CurrentAudience {
		// ADR-015 §7 (2026-12-18 revision): only title or audience edits alter
		// Document metadata representation and rotate documents.metadata_version.
		var err error
		docETag, govETag, err = rotateDocumentMetadataETagsTx(ctx, tx, p.Principal, p.OrganizationID, p.Document)
		if err != nil {
			return zero, "", "", err
		}
	} else {
		govETag = governanceETag(p.Document)
		if newHasUnapproved != p.OldHasUnapproved {
			updatedDocRep, err := documentRepresentationTx(ctx, tx, p.Principal, p.Document, p.OrganizationID)
			if err != nil {
				return zero, "", "", err
			}
			docETag = documentETag(updatedDocRep, p.Document.version)
		}
	}

	newWCVersion, err := workingCopyVersionFromKDocJSON(
		newVersionNonce, p.Principal, p.Role,
		p.Approved, p.NewAudience,
		p.PreparedBody.CompactKDocJSON, p.DocumentID, p.Locale, p.NewTitle,
	)
	if err != nil {
		return zero, "", "", err
	}
	updated := coreapi.WorkingCopy{
		DocumentId:         p.DocumentID,
		Locale:             p.Locale,
		Title:              p.NewTitle,
		Audience:           p.NewAudience,
		ApprovedRevision:   p.Approved,
		Body:               p.PreparedBody.KDocBody,
		WorkingCopyVersion: newWCVersion,
	}
	return updated, docETag, govETag, nil
}
