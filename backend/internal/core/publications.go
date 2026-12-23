package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
	"github.com/oapi-codegen/nullable"
)

// P3-T005 (upgraded to V3 by P2-T082 / ADR-057): immutable Publication snapshot
// generation. One transaction reads the Site draft (sources, navigation, theme,
// locale policy) under the Site write lock, materializes the ADR-021 funnel into
// a Publication Manifest V3 (and FAQ Payload V3), validates the snapshot
// invariants via publicationcontract.ValidateV3 and stores the result
// write-once. Nothing here builds artifacts, previews, activates or rolls back
// and the Site's current Publication pointer never changes; the stored effective
// theme keeps the full eight-token set for the future activation baseline while
// the V3 manifest carries its frozen subset.
const selectPublication = `SELECT id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,created_at,metadata_version FROM publications`

// selectPublicationSummary is selectPublication without the manifest and
// effective_theme columns, for listings that never return them.
const selectPublicationSummary = `SELECT id,site_id,project_id,snapshot_no,summary,created_by,created_at FROM publications`

type publicationRow struct {
	id                       string
	site, project            string
	snapshotNo               int
	manifest, theme, summary []byte
	createdBy                string
	createdAt                time.Time
	version                  string
}

func (s *projectSession) loadPublication(site, id string) (publicationRow, error) {
	var r publicationRow
	err := s.tx.QueryRow(s.ctx, selectPublication+" WHERE site_id=$1 AND id=$2", site, id).
		Scan(&r.id, &r.site, &r.project, &r.snapshotNo, &r.manifest, &r.theme, &r.summary, &r.createdBy, &r.createdAt, &r.version)
	return r, err
}

// snapshotIssues is the multi-error 422 shape for generation rejections. The
// closed InputIssue vocabulary carries the pointer; rejected values stay out
// of the diagnostics, matching every other semantic rejection in this API.
func snapshotIssues(issues ...[2]string) *projectResponse {
	p := problem("VALIDATION_FAILED")
	list := make([]map[string]string, 0, len(issues))
	for _, issue := range issues {
		list = append(list, map[string]string{"pointer": issue[0], "code": issue[1]})
	}
	p.body.(map[string]any)["errors"] = list
	return p
}

// pinnedFunnel is the ADR-021 materialization shared by snapshot generation,
// the advisory risk read and the confirmation equality check: sources
// deduplicate by identity, archived Spaces drop out entirely, and per enabled
// target locale every identity pins its exact approved revision (native or an
// explicit fallback to the default locale) or lands in a hidden class.
type pinnedFunnel struct {
	pinned          map[string]map[string]*pinnedDocument
	files           map[string]map[string]*pinnedFile
	boards          map[string]map[string]*pinnedBoard
	hidden          map[string][]map[string]any
	excluded        map[string]map[string]coreapi.PublicationReferenceDiagnosticReason
	summary         coreapi.PublicationSnapshotSummary
	archivedOrder   []string
	documents       []string // deduplicated KDoc identities, C-collation sorted
	fileIDs         []string // deduplicated approved file identities, C-collation sorted
	boardIDs        []string // deduplicated approved board identities, C-collation sorted
	documentSlugs   map[string]*string
	sourceSpaces    map[string]bool // explicit space sources (incl. archived entries)
	sourceDocuments map[string]bool // documents explicitly listed through a subtree source
	faqs            *faqFunnel
	apis            *apiFunnel
}

func (s *projectSession) resolvePinnedFunnel(site, project string, draft coreapi.SiteDraft) (*pinnedFunnel, error) {
	// Source funnel: identity dedup with archived-Space exclusion (ADR-021).
	sources, err := s.loadSiteSources(site, true)
	if err != nil {
		return nil, err
	}
	entries := []coreapi.SiteSource{}
	if len(sources.body) > 2 {
		if e := json.Unmarshal(sources.body, &entries); e != nil {
			return nil, e
		}
	}
	f := &pinnedFunnel{
		pinned:          map[string]map[string]*pinnedDocument{},
		files:           map[string]map[string]*pinnedFile{},
		boards:          map[string]map[string]*pinnedBoard{},
		hidden:          map[string][]map[string]any{},
		excluded:        map[string]map[string]coreapi.PublicationReferenceDiagnosticReason{},
		summary:         coreapi.PublicationSnapshotSummary{},
		archivedOrder:   []string{},
		sourceSpaces:    map[string]bool{},
		sourceDocuments: map[string]bool{},
	}
	identities := map[string]bool{}
	archived := map[string]bool{}
	allSpaceIDs := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.Kind == "faq_category" || e.Kind == "api_definition" {
			continue
		}
		space, _ := e.SpaceId.Get()
		allSpaceIDs = append(allSpaceIDs, space)
	}
	lifecycles, err := s.loadSpaceLifecycles(project, allSpaceIDs)
	if err != nil {
		return nil, err
	}
	spaceSourceIDs := []string{}
	subtreeKeys := []navSubtreeKey{}
	for _, e := range entries {
		if e.Kind == "faq_category" || e.Kind == "api_definition" {
			continue
		}
		space, _ := e.SpaceId.Get()
		lifecycle, exists := lifecycles[space]
		if !exists || lifecycle == "archived" {
			continue
		}
		if e.Kind == "space" {
			spaceSourceIDs = append(spaceSourceIDs, space)
		} else {
			rootNode, _ := e.RootNodeId.Get()
			subtreeKeys = append(subtreeKeys, navSubtreeKey{spaceID: space, rootNodeID: rootNode})
		}
	}
	spaceDocs, err := s.loadSpaceDocumentIDs(spaceSourceIDs)
	if err != nil {
		return nil, err
	}
	subtreeDocs, err := s.loadSubtreeDocumentIDs(subtreeKeys)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.Kind == "faq_category" || e.Kind == "api_definition" {
			continue
		}
		space, _ := e.SpaceId.Get()
		lifecycle, exists := lifecycles[space]
		if !exists {
			continue
		}
		if e.Kind == "space" && space != "" {
			// Explicit source membership for the excerpt permission boundary;
			// an archived entry still proves the publisher listed the scope.
			f.sourceSpaces[space] = true
		}
		if lifecycle == "archived" {
			if !archived[space] {
				archived[space] = true
				f.archivedOrder = append(f.archivedOrder, space)
			}
			continue
		}
		var docIDs []string
		if e.Kind == "space" {
			docIDs = spaceDocs[space]
		} else {
			rootNode, _ := e.RootNodeId.Get()
			docIDs = subtreeDocs[navSubtreeKey{spaceID: space, rootNodeID: rootNode}]
		}
		for _, document := range docIDs {
			f.summary.RawReferences++
			identities[document] = true
			if e.Kind == "subtree" {
				f.sourceDocuments[document] = true
			}
		}
	}
	f.summary.DedupedCandidates = len(identities)
	f.summary.ArchivedSpaces = len(f.archivedOrder)
	faqSet, err := s.faqSourceCandidates(project, entries)
	if err != nil {
		return nil, err
	}
	if faqSet.present {
		faqFunnel, err := s.resolveFaqFunnel(project, draft, faqSet)
		if err != nil {
			return nil, err
		}
		f.faqs = faqFunnel
		summary := faqFunnel.summary
		f.summary.Faqs = &summary
	}

	targets := draft.EnabledLocales
	defaultKey := normalizeLocale(draft.DefaultLocale)
	apiSet, err := s.apiSourceCandidates(project, entries)
	if err != nil {
		return nil, err
	}
	if apiSet.present {
		f.apis = s.resolveApiFunnel(apiSet, draft)
		summary := f.apis.summary
		f.summary.Apis = &summary
	}

	ids := make([]string, 0, len(identities))
	for document := range identities {
		ids = append(ids, document)
	}
	sort.Strings(ids)
	includeNonKdoc := siteIncludesNonKdocFiles(draft)
	spaces := map[string]string{}
	docDescriptions := map[string]string{}
	kdocIDs := make([]string, 0, len(ids))
	candidateFileIDs := []string{}
	candidateBoardIDs := []string{}
	f.documentSlugs = map[string]*string{}
	variants := map[string]map[string]docVariant{}
	approved := map[string]map[string]approvedRevision{}
	if len(ids) > 0 {
		rows, e := s.tx.Query(s.ctx, "SELECT id,space_id,slug,document_kind,description FROM documents WHERE id = ANY($1) AND deleted_at IS NULL", ids)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var document, space, kind, desc string
			var slug *string
			if e := rows.Scan(&document, &space, &slug, &kind, &desc); e != nil {
				rows.Close()
				return nil, e
			}
			spaces[document] = space
			f.documentSlugs[document] = slug
			docDescriptions[document] = desc
			switch kind {
			case "file":
				if includeNonKdoc {
					candidateFileIDs = append(candidateFileIDs, document)
				}
			case "board":
				if includeNonKdoc {
					candidateBoardIDs = append(candidateBoardIDs, document)
				}
			default:
				kdocIDs = append(kdocIDs, document)
			}
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
		sort.Strings(kdocIDs)
		sort.Strings(candidateFileIDs)
		sort.Strings(candidateBoardIDs)
	}
	ids = kdocIDs
	if len(ids) > 0 {
		rows, e := s.tx.Query(s.ctx, "SELECT document_id,locale,editorial_state,approved_revision FROM document_variants WHERE document_id = ANY($1) AND deleted_at IS NULL", ids)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var document, locale, state string
			var pointer *int64
			if e := rows.Scan(&document, &locale, &state, &pointer); e != nil {
				rows.Close()
				return nil, e
			}
			key := normalizeLocale(locale)
			if variants[key] == nil {
				variants[key] = map[string]docVariant{}
			}
			variant := docVariant{state: state}
			if pointer != nil {
				variant.approved = *pointer
			}
			variants[key][document] = variant
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
		rows, e = s.tx.Query(s.ctx, `SELECT dr.document_id,dr.locale,dr.title,dr.audience FROM document_revisions dr
		JOIN document_variants dv ON dv.document_id=dr.document_id AND dv.locale=dr.locale AND dv.approved_revision=dr.revision_no
		WHERE dr.document_id = ANY($1) AND dv.deleted_at IS NULL`, ids)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var document, locale, title, audience string
			if e := rows.Scan(&document, &locale, &title, &audience); e != nil {
				rows.Close()
				return nil, e
			}
			key := normalizeLocale(locale)
			if approved[key] == nil {
				approved[key] = map[string]approvedRevision{}
			}
			approved[key][document] = approvedRevision{title: title, audience: audience}
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
	}
	approvedFiles := map[string]*pinnedFile{}
	if len(candidateFileIDs) > 0 {
		rows, e := s.tx.Query(s.ctx, `SELECT fs.document_id, d.space_id, fs.title, d.description, sp.default_audience::text,
  fv.version, fv.original_filename, fv.extension, fv.media_type, fv.byte_size, fv.sha256
 FROM document_file_states fs
 JOIN documents d ON d.id = fs.document_id
 JOIN spaces sp ON sp.id = d.space_id
 JOIN document_file_versions fv ON fv.document_id = fs.document_id AND fv.version = fs.approved_version
 WHERE fs.document_id = ANY($1) AND d.deleted_at IS NULL AND fs.editorial_state <> 'archived' AND fs.approved_version IS NOT NULL`, candidateFileIDs)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			pf := &pinnedFile{}
			if e := rows.Scan(&pf.document, &pf.space, &pf.title, &pf.description, &pf.audience,
				&pf.version, &pf.originalFilename, &pf.extension, &pf.mediaType, &pf.byteSize, &pf.sha256); e != nil {
				rows.Close()
				return nil, e
			}
			if strings.TrimSpace(pf.title) == "" {
				pf.title = defaultTitleFromFilename(pf.originalFilename)
			}
			pf.resourceMediaType = stripMediaTypeParams(pf.mediaType)
			pk, _ := deriveFilePreview(pf.extension, pf.mediaType)
			if pk == filePreviewNone {
				pk = "download"
			}
			pf.previewKind = pk
			approvedFiles[pf.document] = pf
			f.fileIDs = append(f.fileIDs, pf.document)
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
		sort.Strings(f.fileIDs)
	}
	approvedBoards := map[string]*pinnedBoard{}
	if len(candidateBoardIDs) > 0 {
		rows, e := s.tx.Query(s.ctx, `SELECT bs.document_id, d.space_id, bs.title, d.description, sp.default_audience::text,
  bv.version, bv.drawing_id, bv.drawing_version, dr.svg_sha256, dr.svg_byte_size,
  dr.png_sha256, dr.png_byte_size, dr.extracted_text
 FROM document_board_states bs
 JOIN documents d ON d.id = bs.document_id
 JOIN spaces sp ON sp.id = d.space_id
 JOIN document_board_versions bv ON bv.document_id = bs.document_id AND bv.version = bs.approved_version
 JOIN drawing_revisions dr ON dr.drawing_id = bv.drawing_id AND dr.version = bv.drawing_version
 WHERE bs.document_id = ANY($1) AND d.deleted_at IS NULL AND bs.editorial_state <> 'archived' AND bs.approved_version IS NOT NULL`, candidateBoardIDs)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			pb := &pinnedBoard{}
			var pngSHA *string
			var pngSize *int64
			if e := rows.Scan(&pb.document, &pb.space, &pb.title, &pb.description, &pb.audience,
				&pb.version, &pb.drawingID, &pb.drawingVersion, &pb.svgSHA, &pb.svgSize,
				&pngSHA, &pngSize, &pb.extractedText); e != nil {
				rows.Close()
				return nil, e
			}
			if pngSHA != nil && *pngSHA != "" && pngSize != nil && *pngSize > 0 {
				pb.pngSHA = *pngSHA
				pb.pngSize = *pngSize
			}
			if strings.TrimSpace(pb.title) == "" {
				pb.title = pb.document
			}
			approvedBoards[pb.document] = pb
			f.boardIDs = append(f.boardIDs, pb.document)
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
		sort.Strings(f.boardIDs)
	}
	if !includeNonKdoc {
		f.summary.DedupedCandidates = len(ids)
	} else {
		f.summary.DedupedCandidates = len(ids) + len(f.fileIDs) + len(f.boardIDs)
	}
	native := func(document, key string) *approvedRevision {
		variant, has := variants[key][document]
		if !has || variant.state == "archived" || variant.approved == 0 {
			return nil
		}
		revision, ok := approved[key][document]
		if !ok {
			return nil
		}
		return &revision
	}

	// Per target: pin visible results (native, or explicit fallback to the
	// default locale whenever the default publishes) and record every other
	// selected identity as hidden, classified for the summary. Language-
	// independent files and boards appear in every target locale natively.
	for _, target := range targets {
		key := normalizeLocale(target)
		f.pinned[key] = map[string]*pinnedDocument{}
		f.files[key] = map[string]*pinnedFile{}
		f.boards[key] = map[string]*pinnedBoard{}
		f.excluded[key] = map[string]coreapi.PublicationReferenceDiagnosticReason{}
		for _, docID := range f.fileIDs {
			copyFile := *approvedFiles[docID]
			copyFile.target = target
			copyFile.actual = target
			f.files[key][docID] = &copyFile
		}
		for _, docID := range f.boardIDs {
			copyBoard := *approvedBoards[docID]
			copyBoard.target = target
			copyBoard.actual = target
			f.boards[key][docID] = &copyBoard
		}
		for _, document := range ids {
			if revision := native(document, key); revision != nil {
				f.pinned[key][document] = &pinnedDocument{document: document, space: spaces[document], target: target, actual: target, revision: variants[key][document].approved, title: revision.title, audience: revision.audience}
				continue
			}
			if draft.MissingLocalePolicy == "fallback" && key != defaultKey {
				if revision := native(document, defaultKey); revision != nil {
					f.pinned[key][document] = &pinnedDocument{document: document, space: spaces[document], target: target, actual: draft.DefaultLocale, fallback: true, revision: variants[defaultKey][document].approved, title: revision.title, audience: revision.audience}
					continue
				}
			}
			variant, has := variants[key][document]
			switch {
			case !has:
				f.summary.HiddenMissingLocale++
				f.excluded[key][document] = "locale_hidden"
			case variant.state == "archived":
				f.summary.ExcludedArchivedVariant++
				f.excluded[key][document] = "target_archived"
			default:
				f.summary.HiddenNoApprovedRevision++
				f.excluded[key][document] = "target_unapproved"
			}
			f.summary.Hidden++
			f.hidden[key] = append(f.hidden[key], map[string]any{"kind": "document", "documentId": document, "spaceId": spaces[document], "targetLocale": target, "reason": "missing_approved_translation"})
		}
	}
	f.documents = ids
	return f, nil
}

// audiencePair is one (kind, identity, audience) anonymous-exposure pair;
// audience is the frozen classification of the exact revision that would
// publish. Documents and FAQs are separate identity families even though the
// confirmation stores them in one covered set (ADR-034).
type audiencePair struct {
	kind     string
	id       string
	audience string
}

// audienceExposure adds the display title of one pinned pair; the stored
// confirmation never carries titles — this is advisory read output only.
type audienceExposure struct {
	kind     string
	id       string
	audience string
	title    string
}

// audienceExposures lists one entry per distinct (kind, identity, audience)
// pair, sorted deterministically and keeping the smallest title when the same
// pair is pinned in several locales. extras carries the frozen excerpt targets
// of a public Site, which are anonymous exposure even when the target document
// itself is not published there.
func audienceExposures(pinned map[string]map[string]*pinnedDocument, faqs map[string]map[string]*faqPin, extras []audienceExposure) []audienceExposure {
	titles := map[audiencePair]string{}
	for _, extra := range extras {
		key := audiencePair{kind: extra.kind, id: extra.id, audience: extra.audience}
		if existing, has := titles[key]; !has || extra.title < existing {
			titles[key] = extra.title
		}
	}
	for _, targets := range pinned {
		for _, pin := range targets {
			if pin.audience == "Public" {
				continue
			}
			key := audiencePair{kind: "document", id: pin.document, audience: pin.audience}
			if existing, has := titles[key]; !has || pin.title < existing {
				titles[key] = pin.title
			}
		}
	}
	for _, targets := range faqs {
		for _, pin := range targets {
			if pin.audience == "Public" {
				continue
			}
			key := audiencePair{kind: "faq", id: pin.faq, audience: pin.audience}
			if existing, has := titles[key]; !has || pin.question < existing {
				titles[key] = pin.question
			}
		}
	}
	out := make([]audienceExposure, 0, len(titles))
	for pair, title := range titles {
		out = append(out, audienceExposure{kind: pair.kind, id: pair.id, audience: pair.audience, title: title})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].kind != out[j].kind {
			return out[i].kind < out[j].kind
		}
		if out[i].id != out[j].id {
			return out[i].id < out[j].id
		}
		if out[i].audience != out[j].audience {
			return out[i].audience < out[j].audience
		}
		return out[i].title < out[j].title
	})
	return out
}

// audiencePairs collects the distinct non-Public pairs a public site would
// publish right now, sorted for deterministic comparison and diagnostics.
func audiencePairs(pinned map[string]map[string]*pinnedDocument, faqs map[string]map[string]*faqPin, extras []audienceExposure) []audiencePair {
	exposures := audienceExposures(pinned, faqs, extras)
	out := make([]audiencePair, len(exposures))
	for i, exposure := range exposures {
		out[i] = audiencePair{exposure.kind, exposure.id, exposure.audience}
	}
	return out
}

func faqPins(funnel *faqFunnel) map[string]map[string]*faqPin {
	if funnel == nil {
		return nil
	}
	return funnel.pinned
}

// audienceIdentities reduces pairs of one kind to distinct sorted identities
// for the closed pointer diagnostics (input pairs are sorted).
func audienceIdentities(pairs []audiencePair, kind string) []string {
	seen := map[string]bool{}
	names := []string{}
	for _, pair := range pairs {
		if pair.kind != kind || seen[pair.id] {
			continue
		}
		seen[pair.id] = true
		names = append(names, pair.id)
	}
	return names
}

// pinnedDocument is one visible (identity, target locale) result fixed to the
// exact approved revision that publishes.
type pinnedDocument struct {
	document string
	space    string
	target   string // draft-configured target label
	actual   string // draft-configured actual label (target or default)
	fallback bool
	revision int64
	title    string
	audience string
	body     map[string]any
	route    string
}

type pinnedFile struct {
	document          string
	space             string
	target            string
	actual            string
	version           int64
	title             string
	description       string
	audience          string
	originalFilename  string
	extension         string
	mediaType         string
	resourceMediaType string
	byteSize          int64
	previewKind       string
	sha256            string
	route             string
}

type pinnedBoard struct {
	document       string
	space          string
	target         string
	actual         string
	version        int64
	drawingID      string
	drawingVersion int64
	title          string
	description    string
	audience       string
	extractedText  string
	svgSHA         string
	svgSize        int64
	pngSHA         string
	pngSize        int64
	route          string
}

type visibleNavItem struct {
	kind  string // "document" | "file" | "board"
	title string
}

func visibleNavItems(docs map[string]*pinnedDocument, files map[string]*pinnedFile, boards map[string]*pinnedBoard) map[string]visibleNavItem {
	out := make(map[string]visibleNavItem, len(docs)+len(files)+len(boards))
	for id, pin := range docs {
		if pin != nil {
			out[id] = visibleNavItem{kind: "document", title: pin.title}
		}
	}
	for id, pin := range files {
		if pin != nil {
			out[id] = visibleNavItem{kind: "file", title: pin.title}
		}
	}
	for id, pin := range boards {
		if pin != nil {
			out[id] = visibleNavItem{kind: "board", title: pin.title}
		}
	}
	return out
}

func nonKdocAudienceExposures(files map[string]map[string]*pinnedFile, boards map[string]map[string]*pinnedBoard) []audienceExposure {
	seen := map[audiencePair]string{}
	record := func(id, audience, title string) {
		if audience == "Public" {
			return
		}
		key := audiencePair{kind: "document", id: id, audience: audience}
		if prev, ok := seen[key]; !ok || title < prev {
			seen[key] = title
		}
	}
	for _, targets := range files {
		for _, pin := range targets {
			record(pin.document, pin.audience, pin.title)
		}
	}
	for _, targets := range boards {
		for _, pin := range targets {
			record(pin.document, pin.audience, pin.title)
		}
	}
	out := make([]audienceExposure, 0, len(seen))
	for pair, title := range seen {
		out = append(out, audienceExposure{kind: pair.kind, id: pair.id, audience: pair.audience, title: title})
	}
	return out
}

func stripMediaTypeParams(raw string) string {
	base := strings.ToLower(strings.TrimSpace(strings.SplitN(raw, ";", 2)[0]))
	if base == "" {
		return "application/octet-stream"
	}
	return base
}

// PublicationFilePath returns the canonical V3 archive path for one exact
// approved file document version.
func PublicationFilePath(documentID string, version int64, extension string) string {
	ext := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(extension), "."))
	validExt := ext != ""
	for i := 0; i < len(ext); i++ {
		c := ext[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			validExt = false
			break
		}
	}
	if !validExt {
		ext = "bin"
	}
	return "files/" + documentID + "/v" + strconv.FormatInt(version, 10) + "." + ext
}

// PublicationDrawingPNGPath returns the canonical V3 archive path for the
// optional raster PNG snapshot of one exact (drawingId, version).
func PublicationDrawingPNGPath(drawingID string, version int64) string {
	return "assets/drawings/" + drawingID + "-v" + strconv.FormatInt(version, 10) + ".png"
}

type approvedRevision struct {
	title    string
	audience string
}

type docVariant struct {
	state    string
	approved int64
}

// assetPin freezes one (assetId, latest version) with its current metadata and
// default AltText; later replacements never rewrite an existing snapshot.
type assetPin struct {
	name       string
	version    int64
	mediaType  string
	byteSize   int64
	sha256     string
	altDefault string
}

var assetResourceExt = map[string]string{
	"image/png":       "png",
	"image/jpeg":      "jpg",
	"image/gif":       "gif",
	"image/svg+xml":   "svg",
	"image/webp":      "webp",
	"image/x-icon":    "ico",
	"application/pdf": "pdf",
}

func assetResourcePath(asset string, version int64, mediaType string) string {
	ext, ok := assetResourceExt[mediaType]
	if !ok {
		ext = "bin"
	}
	return "assets/" + asset + "/v" + strconv.FormatInt(version, 10) + "." + ext
}

// PublicationDrawingPath returns the frozen V3 archive path for one exact
// (drawingId, version) SVG resource.
func PublicationDrawingPath(drawingID string, version int64) string {
	return "assets/drawings/" + drawingID + "-v" + strconv.FormatInt(version, 10) + ".svg"
}

type drawingPin struct {
	drawingID string
	version   int64
	sha256    string
	title     string
}

// manifestRoute joins the Site base path, the target locale and the remaining
// segments; the locale segment keeps same-identity targets distinct per the
// manifest's snapshot-unique route rule.
func manifestRoute(basePath, locale string, rest ...string) string {
	segments := []string{}
	for _, segment := range strings.Split(basePath, "/") {
		if segment != "" {
			segments = append(segments, segment)
		}
	}
	segments = append(segments, locale)
	for _, segment := range rest {
		for _, part := range strings.Split(strings.Trim(segment, "/"), "/") {
			if part != "" {
				segments = append(segments, part)
			}
		}
	}
	return "/" + strings.Join(segments, "/")
}

func kdocBlocks(body map[string]any) []map[string]any {
	content, _ := body["content"].([]any)
	out := make([]map[string]any, 0, len(content))
	for _, item := range content {
		block, _ := item.(map[string]any)
		if block != nil {
			out = append(out, block)
		}
	}
	return out
}

func blockString(block map[string]any, key string) string {
	attrs, _ := block["attrs"].(map[string]any)
	value, _ := attrs[key].(string)
	return value
}

// walkKdocBlocks visits every block of a body and of its nested content in
// document order.
func walkKdocBlocks(blocks []map[string]any, visit func(block map[string]any)) {
	for _, block := range blocks {
		visit(block)
		if children, ok := block["content"].([]any); ok {
			nested := make([]map[string]any, 0, len(children))
			for _, child := range children {
				if node, isMap := child.(map[string]any); isMap {
					nested = append(nested, node)
				}
			}
			walkKdocBlocks(nested, visit)
		}
	}
}

// prefetchPublicationPins reads the Assets and the drawing Revisions the given
// bodies reference in two statements, so bindingsFor finds every pin cached
// whatever the number of references. A reference without a row is left alone:
// bindingsFor reports it at the block that names it, exactly as before.
func (s *projectSession) prefetchPublicationPins(sources []publicationSource, project string, assets map[string]*assetPin, drawings map[string]*drawingPin) error {
	var assetIDs, drawingIDs []string
	var drawingVersions []int64
	seenAsset, seenDrawing := map[string]bool{}, map[string]bool{}
	for _, source := range sources {
		walkKdocBlocks(kdocBlocks(source.body), func(block map[string]any) {
			switch block["type"] {
			case "image", "attachment":
				if assetID := blockString(block, "assetId"); assetID != "" && assets[assetID] == nil && !seenAsset[assetID] {
					seenAsset[assetID] = true
					assetIDs = append(assetIDs, assetID)
				}
			case "drawingBlock":
				attrs, _ := block["attrs"].(map[string]any)
				drawingID, _ := attrs["drawingId"].(string)
				version, _ := attrs["version"].(float64)
				if !idPattern.MatchString(drawingID) || version < 1 {
					return
				}
				key := drawingID + "/" + strconv.FormatInt(int64(version), 10)
				if drawings[key] == nil && !seenDrawing[key] {
					seenDrawing[key] = true
					drawingIDs = append(drawingIDs, drawingID)
					drawingVersions = append(drawingVersions, int64(version))
				}
			}
		})
	}
	if len(assetIDs) > 0 {
		// The highest version of each Asset, as the per-reference read chose it.
		rows, err := s.tx.Query(s.ctx, `SELECT DISTINCT ON (a.id) a.id,a.name,a.default_alt_text,v.version,v.media_type,v.byte_size,v.sha256 FROM assets a
 JOIN asset_versions v ON v.asset_id=a.id
 WHERE a.id = ANY($1) AND a.project_id=$2
 ORDER BY a.id,v.version DESC`, assetIDs, project)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			pin := &assetPin{}
			if err = rows.Scan(&id, &pin.name, &pin.altDefault, &pin.version, &pin.mediaType, &pin.byteSize, &pin.sha256); err != nil {
				rows.Close()
				return err
			}
			assets[id] = pin
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
	}
	if len(drawingIDs) > 0 {
		rows, err := s.tx.Query(s.ctx, `SELECT dr.drawing_id,dr.version,dr.svg_sha256,d.title
 FROM unnest($1::text[],$2::bigint[]) AS k(drawing_id,version)
 JOIN drawing_revisions dr ON dr.drawing_id=k.drawing_id AND dr.version=k.version AND dr.project_id=$3
 JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id`, drawingIDs, drawingVersions, project)
		if err != nil {
			return err
		}
		for rows.Next() {
			pin := &drawingPin{}
			if err = rows.Scan(&pin.drawingID, &pin.version, &pin.sha256, &pin.title); err != nil {
				rows.Close()
				return err
			}
			drawings[pin.drawingID+"/"+strconv.FormatInt(pin.version, 10)] = pin
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// hasBlockId reports whether a KDoc body contains a block with this id, for
// documentRef anchor validation inside the pinned snapshot.
func hasBlockId(body map[string]any, wanted string) bool {
	var walk func(blocks []map[string]any) bool
	walk = func(blocks []map[string]any) bool {
		for _, block := range blocks {
			if id, _ := block["id"].(string); id == wanted {
				return true
			}
			if children, ok := block["content"].([]any); ok {
				nested := make([]map[string]any, 0, len(children))
				for _, child := range children {
					if node, isMap := child.(map[string]any); isMap {
						nested = append(nested, node)
					}
				}
				if walk(nested) {
					return true
				}
			}
		}
		return false
	}
	return walk(kdocBlocks(body))
}

// publicationBuildWarnings derives the closed warning vocabulary from the
// stored snapshot summary. FAQ hidden/fallback/archived-category counts use the
// existing document warning names: a hidden FAQ is hidden content, an archived
// category is an archived source (ADR-034).
func publicationBuildWarnings(raw []byte) ([]string, error) {
	var summary coreapi.PublicationSnapshotSummary
	if err := json.Unmarshal(raw, &summary); err != nil {
		return nil, err
	}
	warnings := []string{}
	add := func(condition bool, name string) {
		if condition {
			warnings = append(warnings, name)
		}
	}
	add(summary.Hidden > 0, "hidden_content")
	add(summary.Fallback > 0, "locale_fallback")
	add(summary.ArchivedSpaces > 0, "archived_sources")
	add(summary.NavDroppedPages > 0, "navigation_dropped")
	// P3-T033: document links degrade to text and documentRef excerpts may be
	// unavailable; every such snapshot carries a closed-vocabulary warning so
	// automatic activation never absorbs the degradation silently.
	if summary.DocumentLinks != nil {
		add(summary.DocumentLinks.TextOnly > 0, "document_link_text_only")
		add(summary.DocumentLinks.AnchorMissing > 0, "anchor_missing")
	}
	if summary.Excerpts != nil {
		add(summary.Excerpts.Unavailable > 0, "excerpt_unavailable")
		add(summary.Excerpts.BindingUnsupported > 0, "excerpt_binding_unsupported")
		add(summary.Excerpts.ScopeRestricted > 0, "excerpt_scope_restricted")
		add(summary.Excerpts.OutsideSources > 0, "excerpt_outside_sources")
		add(summary.Excerpts.AudienceRisk > 0, "excerpt_audience_risk")
	}
	if summary.Faqs != nil {
		add(summary.Faqs.Hidden > 0, "hidden_content")
		add(summary.Faqs.Fallback > 0, "locale_fallback")
		add(len(summary.Faqs.ArchivedCategories) > 0, "archived_sources")
	}
	if summary.Apis != nil {
		add(summary.Apis.NoUsableRevision > 0, "hidden_content")
		add(len(summary.Apis.ArchivedDefinitions) > 0, "archived_sources")
	}
	seen := map[string]bool{}
	unique := warnings[:0]
	for _, warning := range warnings {
		if !seen[warning] {
			seen[warning] = true
			unique = append(unique, warning)
		}
	}
	return unique, nil
}

// loadFaqAnswers reads the pinned answer of every (FAQ, target locale) in one
// statement over UNNEST and returns the pinned Revisions that have no row,
// keyed by target key and FAQ. The payload loop reports the first of them in
// its own visiting order, exactly where the per-FAQ read used to stop.
func (s *projectSession) loadFaqAnswers(funnel *faqFunnel, targets []string) (map[string]bool, error) {
	var keys, faqs, locales []string
	var revisions []int64
	for _, target := range targets {
		key := normalizeLocale(target)
		names := make([]string, 0, len(funnel.pinned[key]))
		for faq := range funnel.pinned[key] {
			names = append(names, faq)
		}
		sort.Strings(names)
		for _, faq := range names {
			pin := funnel.pinned[key][faq]
			keys = append(keys, key)
			faqs = append(faqs, faq)
			locales = append(locales, pin.actual)
			revisions = append(revisions, pin.revision)
		}
	}
	loaded := map[string]bool{}
	if len(keys) == 0 {
		return loaded, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT k.key,k.faq,r.answer
 FROM unnest($1::text[],$2::text[],$3::text[],$4::bigint[]) AS k(key,faq,locale,revision)
 JOIN faq_revisions r ON r.faq_id=k.faq AND r.locale=k.locale AND r.revision_no=k.revision`,
		keys, faqs, locales, revisions)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key, faq string
		var raw []byte
		if err = rows.Scan(&key, &faq, &raw); err != nil {
			return nil, err
		}
		pin := funnel.pinned[key][faq]
		pin.answer = map[string]any{}
		if err = json.Unmarshal(raw, &pin.answer); err != nil {
			return nil, err
		}
		loaded[pinKey(key, faq)] = true
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	missing := map[string]bool{}
	for i := range keys {
		if id := pinKey(keys[i], faqs[i]); !loaded[id] {
			missing[id] = true
		}
	}
	return missing, nil
}

// pinKey identifies one pinned entry of a funnel by target key and identity.
func pinKey(key, id string) string {
	return key + "\x00" + id
}

// createPublication runs the snapshot generation transaction (ADR-022): gate
// the draft, materialize the funnel, validate and store write-once.
func (s *projectSession) createPublication(id string) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, true)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || r.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if len(s.wire.body) != 0 {
		return invalid(""), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var savedPublication, savedFingerprint string
	var savedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT publication_id,fingerprint,response_body FROM publication_create_requests WHERE principal_id=$1 AND site_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, id, key).Scan(&savedPublication, &savedFingerprint, &savedBody)
	if err == nil {
		if savedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.PublicationSnapshot
		if e := json.Unmarshal(savedBody, &original); e != nil {
			return nil, e
		}
		if original.SnapshotNo == nil {
			var snapshotNo int
			if e := s.tx.QueryRow(s.ctx, `SELECT snapshot_no FROM publications WHERE site_id=$1 AND id=$2`, id, savedPublication).Scan(&snapshotNo); e == nil {
				original.SnapshotNo = &snapshotNo
			}
		}
		return &projectResponse{status: 201, body: original, etag: `"` + digest(savedPublication) + `"`}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	draft := r.site.Draft
	// Contract-scope gates: the manifest vocabulary carries public|restricted
	// access and fallback-to-default, and unconfirmed Audience risk never
	// publishes on a public Site. Restricted access is a real runtime mode
	// (ADR-041) authorized per request, so it needs no Audience confirmation.
	var issues [][2]string
	if draft.AccessMode != "public" && draft.AccessMode != "restricted" {
		issues = append(issues, [2]string{"/accessMode", "inconsistent"})
	}
	fallbackLocale := ""
	if !draft.FallbackLocale.IsNull() {
		fallbackLocale, _ = draft.FallbackLocale.Get()
	}
	if draft.MissingLocalePolicy == "fallback" && normalizeLocale(fallbackLocale) != normalizeLocale(draft.DefaultLocale) {
		issues = append(issues, [2]string{"/fallbackLocale", "inconsistent"})
	}
	if len(issues) > 0 {
		return snapshotIssues(issues...), nil
	}

	funnel, err := s.resolvePinnedFunnel(id, project, draft)
	if err != nil {
		return nil, err
	}
	summary := funnel.summary
	pinned := funnel.pinned
	hidden := funnel.hidden
	archivedOrder := funnel.archivedOrder
	ids := funnel.documents
	targets := draft.EnabledLocales

	// Load each pinned revision body once; revisions are immutable, so a late
	// concurrent approval cannot change what this snapshot freezes.
	if err = s.loadPinnedBodies(funnel, targets); err != nil {
		return nil, err
	}
	// The pinned FAQ answers are read in one statement as well. A pinned
	// Revision without its row is reported by the payload loop at the exact
	// place the per-FAQ read used to report it.
	faqAnswersMissing := map[string]bool{}
	if funnel.faqs != nil {
		if faqAnswersMissing, err = s.loadFaqAnswers(funnel.faqs, targets); err != nil {
			return nil, err
		}
	}

	// Resolve every document source before the Audience gate: frozen excerpts
	// can publish content from outside the Site sources, so they join the same
	// anonymous-exposure denominator as published documents and FAQs.
	resolver := newPublicationResolver(s, project, id, draft, funnel)
	// Every reference of the Document and FAQ sources is resolved in a fixed
	// number of statements before the first source is scanned, so the cost
	// no longer follows the number of referenced Documents.
	referencing := make([]publicationSource, 0, len(ids)*len(targets))
	for _, key := range targetKeys(targets) {
		for _, document := range ids {
			if pin := pinned[key][document]; pin != nil {
				referencing = append(referencing, publicationSource{body: pin.body, target: pin.target})
			}
		}
	}
	if funnel.faqs != nil {
		for _, pins := range funnel.faqs.pinned {
			for _, pin := range pins {
				referencing = append(referencing, publicationSource{body: pin.answer, target: pin.target})
			}
		}
	}
	if err = resolver.prefetch(referencing); err != nil {
		return nil, err
	}
	documentResolutions := map[string]map[string]sourceResolution{}
	for _, key := range targetKeys(targets) {
		documentResolutions[key] = map[string]sourceResolution{}
		for _, document := range ids {
			pin := pinned[key][document]
			if pin == nil {
				continue
			}
			resolution, e := resolver.resolveSource(sourceDocumentMode, "document", document, pin.actual, pin.target, pin.revision, pin.body, pin.title)
			if e != nil {
				if errors.Is(e, errDuplicateExcerptSource) {
					return snapshotIssues([2]string{"/excerpts", "inconsistent"}), nil
				}
				return nil, e
			}
			documentResolutions[key][document] = resolution
		}
	}

	// Public-site Audience risk gate (ADR-003 rule 7): non-Public
	// classifications enter an anonymous snapshot only under a stored
	// administrator confirmation that covers every currently flagged
	// (document, audience) pair. Unconfirmed or outgrown risk keeps the
	// original per-document pointers with zero side effects.
	if draft.AccessMode == "public" {
		exposures := append(append([]audienceExposure{}, resolver.exposures...), nonKdocAudienceExposures(funnel.files, funnel.boards)...)
		flagged := audiencePairs(funnel.pinned, faqPins(funnel.faqs), exposures)
		if len(flagged) > 0 {
			coveredPairs, err := s.loadAudienceCoverage(id)
			if err != nil {
				return nil, err
			}
			set := make(map[audiencePair]bool, len(coveredPairs))
			for _, pair := range coveredPairs {
				if key, ok := coveragePair(pair); ok {
					set[key] = true
				}
			}
			uncovered := make([]audiencePair, 0, len(flagged))
			for _, pair := range flagged {
				if !set[pair] {
					uncovered = append(uncovered, pair)
				}
			}
			if len(uncovered) > 0 {
				issues := make([][2]string, 0, len(uncovered))
				for _, document := range audienceIdentities(uncovered, "document") {
					issues = append(issues, [2]string{"/documents/" + document + "/audience", "inconsistent"})
				}
				for _, faq := range audienceIdentities(uncovered, "faq") {
					issues = append(issues, [2]string{"/faqs/" + faq + "/audience", "inconsistent"})
				}
				return snapshotIssues(issues...), nil
			}
		}
	}

	// Navigation lowering: routes first (manual pages and generated subtree
	// children claim the reader paths), then one tree per target locale.
	nav, err := s.loadSiteNavigation(id, true)
	if err != nil {
		return nil, err
	}
	nodes := []coreapi.SiteNavigationNode{}
	if len(nav.body) > 2 {
		if e := json.Unmarshal(nav.body, &nodes); e != nil {
			return nil, e
		}
	}
	stored := navigationEntries(nodes)
	subtrees := map[string]*navigationSubtree{}
	navKeys := []navSubtreeKey{}
	navPending := []struct {
		nodeID string
		key    navSubtreeKey
	}{}
	for _, entry := range stored {
		if entry.node.Kind != "subtree" {
			continue
		}
		space, _ := navScope(entry.node.SpaceId)
		rootNode, _ := navScope(entry.node.RootNodeId)
		key := navSubtreeKey{spaceID: space, rootNodeID: rootNode}
		navKeys = append(navKeys, key)
		navPending = append(navPending, struct {
			nodeID string
			key    navSubtreeKey
		}{nodeID: string(entry.node.NodeId), key: key})
	}
	loadedSubtrees, err := s.loadNavigationSubtrees(navKeys)
	if err != nil {
		return nil, err
	}
	for _, item := range navPending {
		subtrees[item.nodeID] = loadedSubtrees[item.key]
	}
	subtreeRoutes, claimedRoutes, ok := assignSubtreeRoutes(stored, subtrees)
	if !ok {
		return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
	}
	allRouteIDs := make([]string, 0, len(ids)+len(funnel.fileIDs)+len(funnel.boardIDs))
	allRouteIDs = append(allRouteIDs, ids...)
	allRouteIDs = append(allRouteIDs, funnel.fileIDs...)
	allRouteIDs = append(allRouteIDs, funnel.boardIDs...)
	sort.Strings(allRouteIDs)
	defaultRoutes := make(map[string]string, len(allRouteIDs))
	for _, document := range allRouteIDs {
		defaultRoutes[document] = claimContentRoute(claimedRoutes, "", documentRouteSlug(document, funnel.documentSlugs[document]), document)
	}

	// claimRoute fixes one (document, target locale) reader route on its first
	// claim (a second nav entry pointing at the same document in the same
	// locale keeps the first route); two different pinned entries claiming one
	// route is a hard generation rejection.
	routes := map[string]string{}
	routeOwners := map[string]string{}
	claimRoute := func(document, target, route string) bool {
		identity := document + "@" + normalizeLocale(target)
		if _, taken := routes[identity]; taken {
			return true
		}
		if _, taken := routeOwners[route]; taken {
			return false
		}
		routes[identity] = route
		routeOwners[route] = identity
		return true
	}
	reservedIDs := make(map[string]bool, len(stored))
	for _, entry := range stored {
		reservedIDs[string(entry.node.NodeId)] = true
	}
	manifestNavigation := []map[string]any{}
	for _, target := range targets {
		key := normalizeLocale(target)
		seenNode := map[string]bool{}
		visible := visibleNavItems(pinned[key], funnel.files[key], funnel.boards[key])
		subtreeBudget := max(0, s.api.siteNavigationMaxNodes()-countReservedManifestNodes(nodes, visible))
		navDropped := 0
		var lower func(list []coreapi.SiteNavigationNode, depth int) ([]map[string]any, bool)
		lower = func(list []coreapi.SiteNavigationNode, depth int) ([]map[string]any, bool) {
			out := []map[string]any{}
			for i := range list {
				n := &list[i]
				if seenNode[string(n.NodeId)] {
					return nil, false
				}
				seenNode[string(n.NodeId)] = true
				switch n.Kind {
				case "group":
					children := []coreapi.SiteNavigationNode{}
					if !n.Children.IsNull() {
						children, _ = n.Children.Get()
					}
					lowered, ok := lower(children, depth+1)
					if !ok {
						return nil, false
					}
					out = append(out, map[string]any{
						"kind":     "group",
						"id":       string(n.NodeId),
						"label":    resolvedNavigationLabel(n.Labels, target, draft.DefaultLocale, string(n.Label), "", false),
						"children": lowered,
					})
				case "page":
					document, _ := navScope(n.DocumentId)
					item, ok := visible[document]
					if document == "" || !ok {
						navDropped++
						continue
					}
					if !claimRoute(document, target, manifestRoute(draft.BasePath, target, string(n.Route))) {
						return nil, false
					}
					entry := map[string]any{
						"kind":   "page",
						"id":     string(n.NodeId),
						"label":  resolvedNavigationLabel(n.Labels, target, draft.DefaultLocale, string(n.Label), item.title, true),
						"target": map[string]any{"kind": item.kind, "documentId": document},
					}
					// Manual nested pages: keep the parent's own route and
					// target, then lower descendants under it.
					if !n.Children.IsNull() {
						children, _ := n.Children.Get()
						lowered, ok := lower(children, depth+1)
						if !ok {
							return nil, false
						}
						if len(lowered) > 0 {
							entry["children"] = lowered
						}
					}
					out = append(out, entry)
				case "subtree":
					tree := subtrees[string(n.NodeId)]
					rootLabel := resolvedNavigationLabel(n.Labels, target, draft.DefaultLocale, string(n.Label), "", false)
					if normalizeLocale(target) != normalizeLocale(draft.DefaultLocale) && tree != nil && tree.Root != nil && tree.Root.Kind == "folder" {
						// Explicit SiteNavigationNode.labels takes priority; otherwise fall back to
						// the underlying Space folder's localized name for targetLocale.
						hasOverride := false
						if n.Labels != nil {
							for loc, val := range *n.Labels {
								if normalizeLocale(loc) == normalizeLocale(target) && strings.TrimSpace(val) != "" {
									hasOverride = true
									break
								}
							}
						}
						if !hasOverride {
							if v, ok := findFolderLabel(tree.Root.Labels, target); ok {
								rootLabel = v
							} else if tree.SpaceDefaultLocale != "" && strings.EqualFold(target, tree.SpaceDefaultLocale) && tree.Root.Name != nil && *tree.Root.Name != "" {
								rootLabel = *tree.Root.Name
							}
						}
					}
					expanded, ok := expandSubtreeForManifest(
						string(n.NodeId), rootLabel, depth,
						tree, visible, subtreeRoutes[string(n.NodeId)],
						draft.BasePath, target, fallbackLocale, seenNode, reservedIDs, &subtreeBudget, claimRoute,
					)
					if !ok {
						return nil, false
					}
					out = append(out, expanded...)
				}
			}
			return out, true
		}
		tree, ok := lower(nodes, 1)
		if !ok {
			return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
		}
		summary.NavDroppedPages += navDropped
		manifestNavigation = append(manifestNavigation, map[string]any{"targetLocale": target, "items": tree})
	}
	for _, target := range targets {
		key := normalizeLocale(target)
		for _, document := range ids {
			pin := pinned[key][document]
			if pin == nil {
				continue
			}
			identity := document + "@" + key
			if route, has := routes[identity]; has {
				pin.route = route
				continue
			}
			route := manifestRoute(draft.BasePath, target, defaultRoutes[document])
			if !claimRoute(document, target, route) {
				return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
			}
			pin.route = route
		}
		for _, docID := range funnel.fileIDs {
			pin := funnel.files[key][docID]
			if pin == nil {
				continue
			}
			identity := docID + "@" + key
			if route, has := routes[identity]; has {
				pin.route = route
				continue
			}
			route := manifestRoute(draft.BasePath, target, defaultRoutes[docID])
			if !claimRoute(docID, target, route) {
				return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
			}
			pin.route = route
		}
		for _, docID := range funnel.boardIDs {
			pin := funnel.boards[key][docID]
			if pin == nil {
				continue
			}
			identity := docID + "@" + key
			if route, has := routes[identity]; has {
				pin.route = route
				continue
			}
			route := manifestRoute(draft.BasePath, target, defaultRoutes[docID])
			if !claimRoute(docID, target, route) {
				return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
			}
			pin.route = route
		}
	}

	// Bindings, assets and the snippet closure fix every reference block to an
	// exact dependency inside this snapshot (Renderer never re-resolves).
	assets := map[string]*assetPin{}
	drawings := map[string]*drawingPin{}
	missingDrawings := map[string]bool{}
	snippets := map[string]map[string]any{}
	// Each queued snippet carries the block pointer that referenced it, so a
	// failed exact-revision lookup reports the offending reference block.
	type snippetRef struct {
		snippetID string
		revision  int64
		locale    string
		pointer   string
	}
	var snippetQueue []snippetRef
	// fixedBindings covers the exact-version dependency families; document
	// bindings come from the P3-T033 resolution pass and are merged per source.
	type fixedBindings struct {
		assets, drawings, snippets, apis []map[string]any
	}
	bindingsFor := func(pointerPrefix string, body map[string]any, localeForBinding, targetLabel string) (fixedBindings, *[2]string, error) {
		bindAssets := []map[string]any{}
		bindDrawings := []map[string]any{}
		bindSnippets := []map[string]any{}
		bindApis := []map[string]any{}
		var walk func(blocks []map[string]any) (*[2]string, error)
		walk = func(blocks []map[string]any) (*[2]string, error) {
			for _, block := range blocks {
				blockId, _ := block["id"].(string)
				pointer := pointerPrefix + "/blocks/" + blockId
				switch block["type"] {
				case "image", "attachment":
					assetId := blockString(block, "assetId")
					if assets[assetId] == nil {
						var name, alt string
						var version, byteSize int64
						var mediaType, sha string
						err := s.tx.QueryRow(s.ctx, `SELECT a.name,a.default_alt_text,v.version,v.media_type,v.byte_size,v.sha256 FROM assets a
						 JOIN asset_versions v ON v.asset_id=a.id
						 WHERE a.id=$1 AND a.project_id=$2 ORDER BY v.version DESC LIMIT 1`, assetId, project).Scan(&name, &alt, &version, &mediaType, &byteSize, &sha)
						if err != nil {
							return &[2]string{pointer, "inconsistent"}, nil
						}
						assets[assetId] = &assetPin{name: name, version: version, mediaType: mediaType, byteSize: byteSize, sha256: sha, altDefault: alt}
					}
					altText := assets[assetId].altDefault
					if block["type"] == "image" {
						if attrs, ok := block["attrs"].(map[string]any); ok {
							if override, present := attrs["altText"]; present {
								if text, isString := override.(string); isString {
									altText = text
								}
							}
						}
					}
					bindAssets = append(bindAssets, map[string]any{"blockId": blockId, "assetId": assetId, "version": assets[assetId].version, "altText": altText})
				case "drawingBlock":
					attrs, _ := block["attrs"].(map[string]any)
					drawingId, _ := attrs["drawingId"].(string)
					versionFloat, _ := attrs["version"].(float64)
					version := int64(versionFloat)
					if !idPattern.MatchString(drawingId) || version < 1 {
						slog.Default().Warn("omitting malformed drawing reference from publication snapshot",
							"site_id", id, "project_id", project, "pointer", pointer, "drawing_id", drawingId, "version", version)
						break
					}
					drawingKey := drawingId + "/" + strconv.FormatInt(version, 10)
					pin := drawings[drawingKey]
					if pin == nil && !missingDrawings[drawingKey] {
						var svgSha, drawingTitle string
						err := s.tx.QueryRow(s.ctx, `SELECT dr.svg_sha256, d.title
 FROM drawing_revisions dr
 JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
 WHERE dr.drawing_id=$1 AND dr.version=$2 AND dr.project_id=$3`, drawingId, version, project).Scan(&svgSha, &drawingTitle)
						if errors.Is(err, pgx.ErrNoRows) {
							missingDrawings[drawingKey] = true
							slog.Default().Warn("omitting missing or cross-project drawing from publication snapshot",
								"site_id", id, "project_id", project, "pointer", pointer, "drawing_id", drawingId, "version", version)
							break
						}
						if err != nil {
							return nil, err
						}
						pin = &drawingPin{drawingID: drawingId, version: version, sha256: svgSha, title: drawingTitle}
						drawings[drawingKey] = pin
					}
					if pin == nil {
						slog.Default().Warn("omitting missing or cross-project drawing from publication snapshot",
							"site_id", id, "project_id", project, "pointer", pointer, "drawing_id", drawingId, "version", version)
						break
					}
					effectiveTitle := pin.title
					if rawTitle, present := attrs["title"]; present {
						if t, isString := rawTitle.(string); isString {
							effectiveTitle = t
						}
					}
					binding := map[string]any{"blockId": blockId, "drawingId": drawingId, "version": version}
					if effectiveTitle != "" && utf8.RuneCountInString(effectiveTitle) <= maxDrawingTitleRunes {
						binding["title"] = effectiveTitle
					}
					bindDrawings = append(bindDrawings, binding)
				case "snippetRef":
					attrs, _ := block["attrs"].(map[string]any)
					snippetId, _ := attrs["snippetId"].(string)
					revisionNumber, _ := attrs["revision"].(float64)
					bindSnippets = append(bindSnippets, map[string]any{"blockId": blockId, "snippetId": snippetId, "revision": int64(revisionNumber), "locale": localeForBinding})
					snippetQueue = append(snippetQueue, snippetRef{snippetID: snippetId, revision: int64(revisionNumber), locale: localeForBinding, pointer: pointer})
				case "apiRef":
					// ADR-038: an apiRef consumer binds the exact Revision the
					// current API funnel froze for this target locale. A
					// reference outside that fixed set (unknown, archived, or
					// unusable revision) is inconsistent instead of silently
					// resolving "latest".
					attrs, _ := block["attrs"].(map[string]any)
					apiDefinitionId, _ := attrs["apiDefinitionId"].(string)
					var definitionRevision int64
					fixed := false
					if apiDefinitionId != "" && funnel.apis != nil {
						for _, ref := range funnel.apis.entries[normalizeLocale(targetLabel)] {
							if ref.id == apiDefinitionId {
								definitionRevision = ref.revision
								fixed = true
								break
							}
						}
					}
					if !fixed {
						return &[2]string{pointer, "inconsistent"}, nil
					}
					bindApis = append(bindApis, map[string]any{"blockId": blockId, "apiDefinitionId": apiDefinitionId, "definitionRevision": definitionRevision, "targetLocale": targetLabel})
				}
				if children, ok := block["content"].([]any); ok {
					nested := make([]map[string]any, 0, len(children))
					for _, child := range children {
						if node, isMap := child.(map[string]any); isMap {
							nested = append(nested, node)
						}
					}
					if reject, err := walk(nested); reject != nil || err != nil {
						return reject, err
					}
				}
			}
			return nil, nil
		}
		if reject, err := walk(kdocBlocks(body)); reject != nil || err != nil {
			return fixedBindings{}, reject, err
		}
		sortByBlock := func(list []map[string]any) {
			sort.Slice(list, func(i, j int) bool { return list[i]["blockId"].(string) < list[j]["blockId"].(string) })
		}
		sortByBlock(bindAssets)
		sortByBlock(bindDrawings)
		sortByBlock(bindSnippets)
		sortByBlock(bindApis)
		return fixedBindings{assets: bindAssets, drawings: bindDrawings, snippets: bindSnippets, apis: bindApis}, nil, nil
	}
	// mergeBindings joins one source resolution's document bindings with the
	// exact asset/drawing/snippet/API pins. Deterministic order keeps manifest bytes
	// stable for the same snapshot input.
	mergeBindings := func(fixed fixedBindings, documents []map[string]any) map[string]any {
		sorted := make([]map[string]any, len(documents))
		copy(sorted, documents)
		sort.SliceStable(sorted, func(i, j int) bool {
			leftOccurrence, _ := sorted[i]["occurrenceId"].(string)
			rightOccurrence, _ := sorted[j]["occurrenceId"].(string)
			return sorted[i]["blockId"].(string)+"\x00"+leftOccurrence < sorted[j]["blockId"].(string)+"\x00"+rightOccurrence
		})
		out := map[string]any{"assets": fixed.assets, "snippets": fixed.snippets, "documents": sorted, "apis": fixed.apis}
		if len(fixed.drawings) > 0 {
			out["drawings"] = fixed.drawings
		}
		return out
	}

	// The pinned Documents and the FAQ answers are the bodies known so far;
	// their exact-version dependencies are read before the first binding pass.
	if err = s.prefetchPublicationPins(referencing, project, assets, drawings); err != nil {
		return nil, err
	}

	manifestDocuments := []map[string]any{}
	for _, target := range targets {
		key := normalizeLocale(target)
		names := make([]string, 0, len(pinned[key]))
		for document := range pinned[key] {
			names = append(names, document)
		}
		sort.Strings(names)
		for _, document := range names {
			pin := pinned[key][document]
			fixed, reject, err := bindingsFor("/documents/"+document, pin.body, pin.actual, pin.target)
			if err != nil {
				return nil, err
			}
			if reject != nil {
				return snapshotIssues(*reject), nil
			}
			bindings := mergeBindings(fixed, documentResolutions[key][document].bindings)
			summary.Visible++
			if pin.fallback {
				summary.Fallback++
			}
			body := pin.body
			manifestDocuments = append(manifestDocuments, map[string]any{
				"documentId": document, "spaceId": pin.space, "revision": pin.revision,
				"locale":   map[string]any{"target": pin.target, "actual": pin.actual, "fallback": pin.fallback},
				"audience": pin.audience, "title": pin.title, "route": pin.route,
				"body": body, "bindings": bindings,
			})
		}
	}

	// FAQ entries consume the already-frozen Publication V1 faqs[] section
	// (ADR-034). Routes share the global claim set with documents and manual
	// navigation pages; the derived FAQ index route is reserved here so the
	// static reader can never emit two pages on one path.
	manifestFaqs := []map[string]any{}
	faqPayloadRows := []faqPayloadRow{}
	if funnel.faqs != nil {
		for _, target := range targets {
			key := normalizeLocale(target)
			if len(funnel.faqs.pinned[key]) == 0 {
				continue
			}
			indexRoute := manifestRoute(draft.BasePath, target, "faq")
			if _, taken := routeOwners[indexRoute]; taken {
				return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
			}
			routeOwners[indexRoute] = "faq-index@" + key
		}
		for _, target := range targets {
			key := normalizeLocale(target)
			names := make([]string, 0, len(funnel.faqs.pinned[key]))
			for faq := range funnel.faqs.pinned[key] {
				names = append(names, faq)
			}
			sort.Strings(names)
			for _, faq := range names {
				pin := funnel.faqs.pinned[key][faq]
				// The reader-visible route is an opaque slug: the FAQ identity
				// stays in the manifest/payload, never in page addresses or text.
				route := manifestRoute(draft.BasePath, target, "faq", "faq-"+digest(faq + "@" + key)[:10])
				if _, taken := routeOwners[route]; taken {
					return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
				}
				routeOwners[route] = faq + "@" + key
				pin.route = route
				if faqAnswersMissing[pinKey(key, faq)] {
					return snapshotIssues([2]string{"/faqs/" + faq, "inconsistent"}), nil
				}
				answerBody := pin.answer
				fixed, reject, err := bindingsFor("/faqs/"+faq, answerBody, pin.actual, pin.target)
				if err != nil {
					return nil, err
				}
				if reject != nil {
					return snapshotIssues(*reject), nil
				}
				// FAQ payload upgrades to V3 alongside Publication V3 (ADR-057);
				// documentRefs in an answer never freeze an excerpt.
				resolution, err := resolver.resolveSource(sourceFAQMode, "faq", faq, pin.actual, pin.target, pin.revision, answerBody, pin.question)
				if err != nil {
					if errors.Is(err, errDuplicateExcerptSource) {
						return snapshotIssues([2]string{"/excerpts", "inconsistent"}), nil
					}
					return nil, err
				}
				bindings := mergeBindings(fixed, resolution.bindings)
				readerAnswer := answerBody
				categories := []map[string]any{}
				for _, category := range pin.categories {
					categories = append(categories, map[string]any{
						"categoryId": category.id, "name": category.name, "sortOrder": category.sortOrder,
					})
				}
				payload := map[string]any{
					"schema": "faq-payload", "version": 3,
					"projectId": project, "faqId": faq, "revision": pin.revision,
					"locale":   map[string]any{"target": pin.target, "actual": pin.actual, "fallback": pin.fallback},
					"question": pin.question, "audience": pin.audience,
					"answer":     readerAnswer,
					"bindings":   bindings,
					"categories": categories,
				}
				payloadJSON, err := json.Marshal(payload)
				if err != nil {
					return nil, err
				}
				payloadPath := "faqs/" + faq + "/r" + strconv.FormatInt(pin.revision, 10) + "-" + target + ".json"
				payloadSHA := digest(string(payloadJSON))
				faqPayloadRows = append(faqPayloadRows, faqPayloadRow{
					faq: faq, locale: target, path: payloadPath, sha256: payloadSHA, content: payloadJSON,
				})
				manifestFaqs = append(manifestFaqs, map[string]any{
					"scope": "project", "projectId": project, "faqId": faq,
					"revision": pin.revision,
					"locale":   map[string]any{"target": pin.target, "actual": pin.actual, "fallback": pin.fallback},
					"audience": pin.audience, "title": pin.question, "route": pin.route,
					"payload": map[string]any{"path": payloadPath, "sha256": payloadSHA, "mediaType": "application/json"},
				})
			}
		}
	}

	// API entries consume the frozen DefinitionRevision (ADR-038). Routes stay
	// reader-friendly via the Definition slug but remain globally claimed; the
	// derived /api index route is reserved per target so no document, FAQ or
	// navigation page can collide with the future API landing page. The payload
	// keeps the revision bytes verbatim, so readers never see a later revision.
	manifestApis := []map[string]any{}
	apiPayloadRows := []apiPayloadRow{}
	if funnel.apis != nil && len(funnel.apis.set.eligible) > 0 {
		for _, target := range targets {
			key := normalizeLocale(target)
			indexRoute := manifestRoute(draft.BasePath, target, "api")
			if _, taken := routeOwners[indexRoute]; taken {
				return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
			}
			routeOwners[indexRoute] = "api-index@" + key
		}
		contracts := map[string]*coreapi.ApiDefinitionContract{}
		for _, target := range targets {
			key := normalizeLocale(target)
			for _, ref := range funnel.apis.entries[key] {
				contract, has := contracts[ref.id]
				if !has {
					parsed, err := apiContract(ref)
					if err != nil {
						return snapshotIssues([2]string{"/apis/" + ref.id, "inconsistent"}), nil
					}
					contract = parsed
					contracts[ref.id] = contract
				}
				segment := ref.slug
				if segment == "" {
					segment = ref.id
				}
				route := manifestRoute(draft.BasePath, target, "api", segment)
				if _, taken := routeOwners[route]; taken {
					return snapshotIssues([2]string{"/routes", "inconsistent"}), nil
				}
				routeOwners[route] = "api/" + ref.id + "@" + key
				row, err := apiPayloadRowFor(project, ref, contract, target)
				if err != nil {
					return nil, err
				}
				apiPayloadRows = append(apiPayloadRows, row)
				manifestApis = append(manifestApis, map[string]any{
					"scope": "project", "projectId": project, "apiDefinitionId": ref.id,
					"definitionRevision": ref.revision, "apiVersion": ref.apiVersion,
					"locale":   map[string]any{"target": target, "actual": target, "fallback": false},
					"audience": "Public", "title": ref.name, "route": route,
					"payload": map[string]any{"path": row.path, "sha256": row.sha256, "mediaType": "application/json"},
				})
			}
		}
	}

	// Snippet closure: exact approved revisions of the host locale, recursively,
	// with cycle rejection — the manifest forbids re-resolution by consumers.
	inProgress := map[string]bool{}
	done := map[string]bool{}
	// snippetClosureRow is one exact Revision the current level names.
	type snippetClosureRow struct {
		body       []byte
		approvedAt *time.Time
		name       string
	}
	snippetKeyOf := func(item snippetRef) string {
		return item.snippetID + "/" + strconv.FormatInt(item.revision, 10) + "/" + item.locale
	}
	// The queue is drained one level at a time: one statement reads every
	// Revision a level names, then the level is judged in queue order, so a
	// missing or unapproved Revision still names the block that led to it.
	for len(snippetQueue) > 0 {
		level := snippetQueue
		snippetQueue = nil
		var ids []string
		var numbers []int64
		var locales []string
		queued := map[string]bool{}
		for _, item := range level {
			key := snippetKeyOf(item)
			if done[key] || queued[key] {
				continue
			}
			queued[key] = true
			ids = append(ids, item.snippetID)
			numbers = append(numbers, item.revision)
			locales = append(locales, item.locale)
		}
		loaded := map[string]*snippetClosureRow{}
		if len(ids) > 0 {
			rows, e := s.tx.Query(s.ctx, `SELECT r.snippet_id,r.revision_no,r.locale,r.body,r.approved_at,n.name
 FROM unnest($1::text[],$2::bigint[],$3::text[]) AS k(snippet_id,revision,locale)
 JOIN snippet_revisions r ON r.snippet_id=k.snippet_id AND r.revision_no=k.revision AND r.locale=k.locale
 JOIN snippets n ON n.id=r.snippet_id
 WHERE n.project_id=$4`, ids, numbers, locales, project)
			if e != nil {
				return nil, e
			}
			for rows.Next() {
				row := &snippetClosureRow{}
				var snippetID, locale string
				var revisionNumber int64
				if e = rows.Scan(&snippetID, &revisionNumber, &locale, &row.body, &row.approvedAt, &row.name); e != nil {
					rows.Close()
					return nil, e
				}
				loaded[snippetID+"/"+strconv.FormatInt(revisionNumber, 10)+"/"+locale] = row
			}
			e = rows.Err()
			rows.Close()
			if e != nil {
				return nil, e
			}
		}
		for _, item := range level {
			snippetID, revisionNumber, locale := item.snippetID, item.revision, item.locale
			snippetKey := snippetKeyOf(item)
			if done[snippetKey] {
				continue
			}
			if inProgress[snippetKey] {
				return snapshotIssues([2]string{"/snippets", "inconsistent"}), nil
			}
			inProgress[snippetKey] = true
			row := loaded[snippetKey]
			if row == nil || row.approvedAt == nil {
				return snapshotIssues([2]string{item.pointer, "inconsistent"}), nil
			}
			snippetBody := map[string]any{}
			if e := json.Unmarshal(row.body, &snippetBody); e != nil {
				return nil, e
			}
			fixed, reject, err := bindingsFor("/snippets/"+snippetID, snippetBody, locale, locale)
			if err != nil {
				return nil, err
			}
			if reject != nil {
				return snapshotIssues(*reject), nil
			}
			resolution, err := resolver.resolveSource(sourceSnippetMode, "snippet", snippetID, locale, locale, revisionNumber, snippetBody, row.name)
			if err != nil {
				if errors.Is(err, errDuplicateExcerptSource) {
					return snapshotIssues([2]string{"/excerpts", "inconsistent"}), nil
				}
				return nil, err
			}
			bindings := mergeBindings(fixed, resolution.bindings)
			readerSnippetBody := snippetBody
			snippets[snippetKey] = map[string]any{"snippetId": snippetID, "revision": revisionNumber, "locale": locale, "body": readerSnippetBody, "bindings": bindings}
			done[snippetKey] = true
			delete(inProgress, snippetKey)
		}
	}
	snippetList := make([]map[string]any, 0, len(snippets))
	for _, value := range snippets {
		snippetList = append(snippetList, value)
	}
	sort.Slice(snippetList, func(i, j int) bool {
		left := snippetList[i]
		right := snippetList[j]
		return left["snippetId"].(string)+"/"+strconv.FormatInt(left["revision"].(int64), 10)+"/"+left["locale"].(string) <
			right["snippetId"].(string)+"/"+strconv.FormatInt(right["revision"].(int64), 10)+"/"+right["locale"].(string)
	})
	// Explicit cycle check over the frozen binding graph: the queue's
	// done/inProgress bookkeeping alone cannot catch A→B→A once A finishes,
	// and the manifest forbids cyclic snippet dependencies outright.
	snippetGraph := map[string][]string{}
	for key, value := range snippets {
		edges := []string{}
		for _, binding := range value["bindings"].(map[string]any)["snippets"].([]map[string]any) {
			edges = append(edges, binding["snippetId"].(string)+"/"+strconv.FormatInt(binding["revision"].(int64), 10)+"/"+binding["locale"].(string))
		}
		snippetGraph[key] = edges
	}
	snippetState := map[string]int{}
	var visitSnippet func(key string) bool
	visitSnippet = func(key string) bool {
		switch snippetState[key] {
		case 1:
			return false
		case 2:
			return true
		}
		snippetState[key] = 1
		for _, next := range snippetGraph[key] {
			if !visitSnippet(next) {
				return false
			}
		}
		snippetState[key] = 2
		return true
	}
	for key := range snippetGraph {
		if !visitSnippet(key) {
			return snapshotIssues([2]string{"/snippets", "inconsistent"}), nil
		}
	}

	manifestTheme, themeRow, err := s.publicationTheme(id, project, draft, assets)
	if err != nil {
		return nil, err
	}

	manifestAssets := []map[string]any{}
	assetNames := make([]string, 0, len(assets))
	for assetId := range assets {
		assetNames = append(assetNames, assetId)
	}
	sort.Strings(assetNames)
	for _, assetId := range assetNames {
		pin := assets[assetId]
		entry := map[string]any{
			"assetId":        assetId,
			"version":        pin.version,
			"resource":       map[string]any{"path": assetResourcePath(assetId, pin.version, pin.mediaType), "sha256": pin.sha256, "mediaType": pin.mediaType},
			"defaultAltText": pin.altDefault,
		}
		if pin.name != "" {
			entry["name"] = pin.name
		}
		if pin.byteSize >= 0 {
			entry["byteSize"] = pin.byteSize
		}
		manifestAssets = append(manifestAssets, entry)
	}
	manifestDrawings := []map[string]any{}
	if len(drawings) > 0 {
		drawingKeys := make([]string, 0, len(drawings))
		for k := range drawings {
			drawingKeys = append(drawingKeys, k)
		}
		sort.Slice(drawingKeys, func(i, j int) bool {
			left, right := drawings[drawingKeys[i]], drawings[drawingKeys[j]]
			if left.drawingID != right.drawingID {
				return left.drawingID < right.drawingID
			}
			return left.version < right.version
		})
		for _, k := range drawingKeys {
			pin := drawings[k]
			manifestDrawings = append(manifestDrawings, map[string]any{
				"drawingId": pin.drawingID,
				"version":   pin.version,
				"resource": map[string]any{
					"path":      PublicationDrawingPath(pin.drawingID, pin.version),
					"sha256":    pin.sha256,
					"mediaType": "image/svg+xml",
				},
			})
		}
	}
	hiddenList := []map[string]any{}
	for _, target := range targets {
		key := normalizeLocale(target)
		sort.Slice(hidden[key], func(i, j int) bool {
			return hidden[key][i]["documentId"].(string) < hidden[key][j]["documentId"].(string)
		})
		hiddenList = append(hiddenList, hidden[key]...)
		if funnel.faqs != nil {
			faqHidden := funnel.faqs.hidden[key]
			sort.Slice(faqHidden, func(i, j int) bool {
				return faqHidden[i]["faqId"].(string) < faqHidden[j]["faqId"].(string)
			})
			hiddenList = append(hiddenList, faqHidden...)
		}
	}
	summary.Snippets = len(snippetList)
	summary.Assets = len(manifestAssets)
	summary.NavigationTrees = len(manifestNavigation)
	excerpts, referenceDiagnostics, diagnosticsTruncated := resolver.finalize()
	summary.DocumentLinks = &coreapi.PublicationDocumentLinkSummary{
		Resolved: resolver.links.resolved, TextOnly: resolver.links.textOnly, AnchorMissing: resolver.links.anchorMissing,
	}
	summary.Excerpts = &coreapi.PublicationExcerptSummary{
		Total: resolver.excerpts.total, Available: resolver.excerpts.available,
		Unavailable: resolver.excerpts.unavailable, BindingUnsupported: resolver.excerpts.bindingUnsupported,
		ScopeRestricted: resolver.excerpts.scopeRestricted, OutsideSources: resolver.excerpts.outsideSources,
		AudienceRisk: resolver.excerpts.audienceRisk,
	}

	publicationID := newEntityID("pub")
	var happened time.Time
	if err = s.tx.QueryRow(s.ctx, "SELECT clock_timestamp()").Scan(&happened); err != nil {
		return nil, err
	}
	missingPolicy := "hide"
	if draft.MissingLocalePolicy == "fallback" {
		missingPolicy = "fallback-to-default"
	}
	manifest := map[string]any{
		"schema": "publication", "version": 3, "publicationId": publicationID,
		// ADR-068: reader sitemap.xml <lastmod> anchor. The snapshot time is
		// immutable with the manifest; historical snapshots without the field
		// keep serving (the renderer simply omits <lastmod> for them).
		"generatedAt": happened.UTC().Format(time.RFC3339),
		"site":        map[string]any{"siteId": id, "projectId": project, "name": draft.Name, "access": map[string]any{"mode": draft.AccessMode}},
		"theme":       manifestTheme,
		"locales":     map[string]any{"default": draft.DefaultLocale, "targets": targets, "missingTranslation": missingPolicy},
		"navigation":  manifestNavigation,
		"documents":   manifestDocuments,
		"snippets":    snippetList,
		"faqs":        manifestFaqs,
		"apis":        manifestApis,
		"assets":      manifestAssets,
		"resolution":  map[string]any{"hidden": hiddenList, "archivedSpaces": archivedOrder},
		"excerpts":    excerpts,
	}
	manifestFiles := []map[string]any{}
	manifestBoards := []map[string]any{}
	for _, target := range targets {
		key := normalizeLocale(target)
		for _, docID := range funnel.fileIDs {
			pin := funnel.files[key][docID]
			if pin == nil {
				continue
			}
			manifestFiles = append(manifestFiles, map[string]any{
				"documentId":       pin.document,
				"spaceId":          pin.space,
				"version":          pin.version,
				"locale":           map[string]any{"target": pin.target, "actual": pin.actual, "fallback": false},
				"audience":         pin.audience,
				"title":            pin.title,
				"description":      pin.description,
				"route":            pin.route,
				"originalFilename": pin.originalFilename,
				"extension":        pin.extension,
				"mediaType":        pin.mediaType,
				"byteSize":         pin.byteSize,
				"previewKind":      pin.previewKind,
				"resource": map[string]any{
					"path":      PublicationFilePath(pin.document, pin.version, pin.extension),
					"sha256":    pin.sha256,
					"mediaType": pin.resourceMediaType,
				},
			})
		}
		for _, docID := range funnel.boardIDs {
			pin := funnel.boards[key][docID]
			if pin == nil {
				continue
			}
			entry := map[string]any{
				"documentId":     pin.document,
				"spaceId":        pin.space,
				"version":        pin.version,
				"drawingId":      pin.drawingID,
				"drawingVersion": pin.drawingVersion,
				"locale":         map[string]any{"target": pin.target, "actual": pin.actual, "fallback": false},
				"audience":       pin.audience,
				"title":          pin.title,
				"description":    pin.description,
				"route":          pin.route,
				"svg": map[string]any{
					"path":      PublicationDrawingPath(pin.drawingID, pin.drawingVersion),
					"sha256":    pin.svgSHA,
					"mediaType": "image/svg+xml",
				},
			}
			if pin.extractedText != "" {
				entry["extractedText"] = pin.extractedText
			}
			if pin.pngSHA != "" {
				entry["png"] = map[string]any{
					"path":      PublicationDrawingPNGPath(pin.drawingID, pin.drawingVersion),
					"sha256":    pin.pngSHA,
					"mediaType": "image/png",
				}
			}
			manifestBoards = append(manifestBoards, entry)
		}
	}
	if len(manifestDrawings) > 0 {
		manifest["drawings"] = manifestDrawings
	}
	if len(manifestFiles) > 0 {
		manifest["files"] = manifestFiles
	}
	if len(manifestBoards) > 0 {
		manifest["boards"] = manifestBoards
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	// Self-check the new snapshot against the same frozen V3 closure the
	// Worker enforces, so a resolver defect can never become a stored build.
	selfFiles := map[string][]byte{}
	for _, payload := range faqPayloadRows {
		selfFiles[payload.path] = payload.content
	}
	if err = publicationcontract.ValidateV3(manifestJSON, selfFiles); err != nil {
		return nil, fmt.Errorf("generated publication V3 manifest is invalid: %w", err)
	}
	summaryJSON, err := json.Marshal(summary)
	if err != nil {
		return nil, err
	}
	diagnosticsJSON, err := json.Marshal(referenceDiagnostics)
	if err != nil {
		return nil, err
	}
	version := randomSecretToken()
	var snapshotNo int
	if err = s.tx.QueryRow(s.ctx, `SELECT COALESCE(MAX(snapshot_no), 0) + 1 FROM publications WHERE site_id=$1`, id).Scan(&snapshotNo); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,created_at,metadata_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		publicationID, id, project, snapshotNo, manifestJSON, themeRow, summaryJSON, s.principal, happened, version); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO publication_reference_diagnostics(publication_id,items,truncated) VALUES($1,$2,$3)`,
		publicationID, diagnosticsJSON, diagnosticsTruncated); err != nil {
		return nil, err
	}
	// Payloads are stored row per FAQ and API Revision; UNNEST writes each
	// family in one statement whatever the count.
	faqIDs := make([]string, len(faqPayloadRows))
	faqLocales := make([]string, len(faqPayloadRows))
	faqPaths := make([]string, len(faqPayloadRows))
	faqSHAs := make([]string, len(faqPayloadRows))
	faqContents := make([][]byte, len(faqPayloadRows))
	for i, payload := range faqPayloadRows {
		faqIDs[i], faqLocales[i], faqPaths[i], faqSHAs[i], faqContents[i] = payload.faq, payload.locale, payload.path, payload.sha256, payload.content
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
 SELECT $1,k.faq,k.locale,k.path,k.sha256,'application/json',octet_length(k.content),k.content
 FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::bytea[]) AS k(faq,locale,path,sha256,content)`,
		publicationID, faqIDs, faqLocales, faqPaths, faqSHAs, faqContents); err != nil {
		return nil, err
	}
	apiIDs := make([]string, len(apiPayloadRows))
	apiRevisions := make([]int64, len(apiPayloadRows))
	apiLocales := make([]string, len(apiPayloadRows))
	apiPaths := make([]string, len(apiPayloadRows))
	apiSHAs := make([]string, len(apiPayloadRows))
	apiSizes := make([]int, len(apiPayloadRows))
	apiContents := make([][]byte, len(apiPayloadRows))
	for i, payload := range apiPayloadRows {
		apiIDs[i], apiRevisions[i], apiLocales[i], apiPaths[i], apiSHAs[i], apiSizes[i], apiContents[i] =
			payload.definitionID, payload.revision, payload.locale, payload.path, payload.sha256, payload.byteSize, payload.content
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
 SELECT $1,k.definition,k.revision,k.locale,k.path,k.sha256,'application/json',k.size,k.content
 FROM unnest($2::text[],$3::bigint[],$4::text[],$5::text[],$6::text[],$7::int[],$8::bytea[]) AS k(definition,revision,locale,path,sha256,size,content)`,
		publicationID, apiIDs, apiRevisions, apiLocales, apiPaths, apiSHAs, apiSizes, apiContents); err != nil {
		return nil, err
	}
	response := coreapi.PublicationSnapshot{
		PublicationId: coreapi.Id(publicationID), SiteId: coreapi.Id(id), ProjectId: coreapi.Id(project),
		SnapshotNo: &snapshotNo, CreatedByUserId: coreapi.Id(s.principal), CreatedAt: happened, Summary: summary,
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO publication_create_requests(principal_id,site_id,request_key,fingerprint,publication_id,response_body,completed_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()) ON CONFLICT(principal_id,site_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,publication_id=excluded.publication_id,response_body=excluded.response_body,completed_at=clock_timestamp()`,
		s.principal, id, key, fingerprint, publicationID, encoded); err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: response, etag: `"` + digest(version) + `"`}, nil
}

// targetKeys returns the normalized keys of the configured targets in order.
func targetKeys(targets []string) []string {
	keys := make([]string, 0, len(targets))
	for _, target := range targets {
		keys = append(keys, normalizeLocale(target))
	}
	return keys
}

func (s *projectSession) freezeAppearanceAsset(site, project, field string, ref nullable.Nullable[string], assets map[string]*assetPin) (map[string]any, error) {
	if ref.IsNull() {
		return nil, nil
	}
	assetID, err := ref.Get()
	if err != nil || assetID == "" {
		return nil, nil
	}
	var retired bool
	err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM asset_cleanup_candidates WHERE asset_id=$1 AND retired_at IS NOT NULL)`, assetID).Scan(&retired)
	if err != nil {
		return nil, err
	}
	if retired {
		slog.Default().Warn("omitting retired appearance asset from publication snapshot", "site_id", site, "field", field)
		return nil, nil
	}
	pin := assets[assetID]
	if pin == nil {
		var name, alt string
		var version, byteSize int64
		var mediaType, sha string
		err := s.tx.QueryRow(s.ctx, `SELECT a.name,a.default_alt_text,v.version,v.media_type,v.byte_size,v.sha256 FROM assets a
			JOIN asset_versions v ON v.asset_id=a.id
			WHERE a.id=$1 AND a.project_id=$2
			ORDER BY v.version DESC LIMIT 1`, assetID, project).Scan(&name, &alt, &version, &mediaType, &byteSize, &sha)
		if errors.Is(err, pgx.ErrNoRows) {
			slog.Default().Warn("omitting unavailable appearance asset from publication snapshot", "site_id", site, "field", field)
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !safeAppearanceImageMediaTypes[mediaType] {
			slog.Default().Warn("omitting non-image appearance asset from publication snapshot", "site_id", site, "field", field)
			return nil, nil
		}
		pin = &assetPin{name: name, version: version, mediaType: mediaType, byteSize: byteSize, sha256: sha, altDefault: alt}
		assets[assetID] = pin
	} else if !safeAppearanceImageMediaTypes[pin.mediaType] {
		slog.Default().Warn("omitting non-image appearance asset from publication snapshot", "site_id", site, "field", field)
		return nil, nil
	}
	return map[string]any{
		"assetId":      assetID,
		"version":      pin.version,
		"resourcePath": assetResourcePath(assetID, pin.version, pin.mediaType),
	}, nil
}

func manifestAppearanceLinks(links []coreapi.SiteAppearanceLink) []map[string]any {
	out := make([]map[string]any, 0, len(links))
	for _, item := range links {
		out = append(out, map[string]any{"label": item.Label, "url": item.Url})
	}
	return out
}

// publicationTheme resolves draft overrides, dual-mode template tokens, and
// controlled appearance (including exact-version branding asset freezing) into
// the V3 manifest theme node, while keeping effective_theme as the exact
// eight-token set for the activation baseline.
func (s *projectSession) publicationTheme(site, project string, draft coreapi.SiteDraft, assets map[string]*assetPin) (map[string]any, []byte, error) {
	row, err := s.loadSiteTheme(site, true)
	if err != nil {
		return nil, nil, err
	}
	overrides := emptyThemeOverrides()
	if len(row.overrides) > 2 {
		if e := json.Unmarshal(row.overrides, &overrides); e != nil {
			return nil, nil, e
		}
	}
	spec, _ := resolvePresetSpec(draft.ThemePreset)
	effective := effectiveThemeTokens(overrides, spec.light)
	darkEffective := effectiveDarkThemeTokens(overrides, spec.dark)
	appearance, err := resolveStoredAppearance(draft.ThemePreset, row.appearance)
	if err != nil {
		return nil, nil, err
	}
	frozenAppearance := map[string]any{
		"colorMode":    string(appearance.ColorMode),
		"homeMode":     string(appearance.HomeMode),
		"contentWidth": string(appearance.ContentWidth),
	}
	if !appearance.BrandSubtitle.IsNull() {
		if val, e := appearance.BrandSubtitle.Get(); e == nil {
			frozenAppearance["brandSubtitle"] = val
		}
	}
	for _, slot := range []struct {
		key string
		id  nullable.Nullable[string]
	}{
		{"logo", appearance.LogoAssetId},
		{"darkLogo", appearance.DarkLogoAssetId},
		{"favicon", appearance.FaviconAssetId},
	} {
		frozenRef, e := s.freezeAppearanceAsset(site, project, slot.key, slot.id, assets)
		if e != nil {
			return nil, nil, e
		}
		if frozenRef != nil {
			frozenAppearance[slot.key] = frozenRef
		}
	}
	if !appearance.Announcement.IsNull() {
		if ann, e := appearance.Announcement.Get(); e == nil {
			annMap := map[string]any{
				"enabled": ann.Enabled,
				"text":    ann.Text,
			}
			if !ann.LinkLabel.IsNull() {
				if v, ok := ann.LinkLabel.Get(); ok == nil {
					annMap["linkLabel"] = v
				}
			}
			if !ann.LinkUrl.IsNull() {
				if v, ok := ann.LinkUrl.Get(); ok == nil {
					annMap["linkUrl"] = v
				}
			}
			frozenAppearance["announcement"] = annMap
		}
	}
	if !appearance.Hero.IsNull() {
		if hero, e := appearance.Hero.Get(); e == nil {
			heroMap := map[string]any{}
			if !hero.Title.IsNull() {
				if v, ok := hero.Title.Get(); ok == nil {
					heroMap["title"] = v
				}
			}
			if !hero.Subtitle.IsNull() {
				if v, ok := hero.Subtitle.Get(); ok == nil {
					heroMap["subtitle"] = v
				}
			}
			if !hero.CliCommand.IsNull() {
				if v, ok := hero.CliCommand.Get(); ok == nil {
					heroMap["cliCommand"] = v
				}
			}
			if hero.QuickTopics != nil {
				heroMap["quickTopics"] = manifestAppearanceLinks(*hero.QuickTopics)
			}
			frozenAppearance["hero"] = heroMap
		}
	}
	if appearance.HeaderLinks != nil {
		frozenAppearance["headerLinks"] = manifestAppearanceLinks(*appearance.HeaderLinks)
	} else {
		frozenAppearance["headerLinks"] = []map[string]any{}
	}
	if !appearance.Footer.IsNull() {
		if footer, e := appearance.Footer.Get(); e == nil {
			footerMap := map[string]any{}
			if !footer.Copyright.IsNull() {
				if v, ok := footer.Copyright.Get(); ok == nil {
					footerMap["copyright"] = v
				}
			}
			if footer.Columns != nil {
				cols := make([]map[string]any, 0, len(*footer.Columns))
				for _, col := range *footer.Columns {
					cols = append(cols, map[string]any{
						"title": col.Title,
						"links": manifestAppearanceLinks(col.Links),
					})
				}
				footerMap["columns"] = cols
			}
			frozenAppearance["footer"] = footerMap
		}
	}
	manifest := map[string]any{
		"name":      draft.ThemePreset,
		"presetKey": draft.ThemePreset,
		"tokens": map[string]any{
			"primaryColor":    string(effective.BrandPrimary),
			"backgroundColor": string(effective.PageBackground),
			"textColor":       string(effective.BodyText),
			"fontFamily":      "system-sans",
		},
		"darkTokens": darkEffective,
		"appearance": frozenAppearance,
	}
	encoded, err := json.Marshal(effective)
	if err != nil {
		return nil, nil, err
	}
	return manifest, encoded, nil
}

// listPublications orders immutable snapshots by identity; cursor pages come
// from the same permission-generation snapshot pattern as Sites.
func (s *projectSession) listPublications(id string, q url.Values) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, false)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	limit := 50
	if v, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(v[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("publication-list", id)
	afterID := ""
	if cursor, ok := q["cursor"]; ok {
		keys, cursorReject := s.decodeKeysetCursor(cursor[0], "publication-list", id, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterID = keys[0]
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM publications WHERE site_id=$1`, id).Scan(&total); err != nil {
		return nil, err
	}
	rows, e := s.tx.Query(s.ctx, selectPublicationSummary+` WHERE site_id=$1 AND ($2='' OR id COLLATE "C" > $2 COLLATE "C") ORDER BY id COLLATE "C" LIMIT $3`, id, afterID, limit+1)
	if e != nil {
		return nil, e
	}
	items := []coreapi.PublicationSnapshot{}
	for rows.Next() {
		var row publicationRow
		if e := rows.Scan(&row.id, &row.site, &row.project, &row.snapshotNo, &row.summary, &row.createdBy, &row.createdAt); e != nil {
			rows.Close()
			return nil, e
		}
		snapshotNo := row.snapshotNo
		item := coreapi.PublicationSnapshot{
			PublicationId: coreapi.Id(row.id), SiteId: coreapi.Id(row.site), ProjectId: coreapi.Id(row.project),
			SnapshotNo: &snapshotNo, CreatedByUserId: coreapi.Id(row.createdBy), CreatedAt: row.createdAt,
		}
		if e := json.Unmarshal(row.summary, &item.Summary); e != nil {
			rows.Close()
			return nil, e
		}
		items = append(items, item)
	}
	if e := rows.Err(); e != nil {
		rows.Close()
		return nil, e
	}
	rows.Close()
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	result := coreapi.PublicationList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("publication-list", id, generation, limit, filterDigest, string(last.PublicationId)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

// getPublication returns the immutable detail with the strong ETag of the
// frozen representation; cross-Site identities stay masked 404.
func (s *projectSession) getPublication(site, id string) (*projectResponse, error) {
	project, reject, err := s.siteProject(site)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(site, p, false)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	if !idPattern.MatchString(id) {
		return invalid("/publicationId"), nil
	}
	row, err := s.loadPublication(site, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	snapshotNo := row.snapshotNo
	detail := coreapi.PublicationSnapshotDetail{
		PublicationId: coreapi.Id(row.id), SiteId: coreapi.Id(row.site), ProjectId: coreapi.Id(row.project),
		SnapshotNo: &snapshotNo, CreatedByUserId: coreapi.Id(row.createdBy), CreatedAt: row.createdAt,
	}
	if err = json.Unmarshal(row.summary, &detail.Summary); err != nil {
		return nil, err
	}
	if err = json.Unmarshal(row.theme, &detail.EffectiveTheme); err != nil {
		return nil, err
	}
	if err = json.Unmarshal(row.manifest, &detail.Manifest); err != nil {
		return nil, err
	}
	// P3-T033: the publisher-only resolution diagnostics are frozen beside the
	// snapshot. Historical rows predate the table and read as an empty page.
	var diagnosticsJSON []byte
	diagnosticsTruncated := false
	err = s.tx.QueryRow(s.ctx, `SELECT items,truncated FROM publication_reference_diagnostics WHERE publication_id=$1`, id).Scan(&diagnosticsJSON, &diagnosticsTruncated)
	if errors.Is(err, pgx.ErrNoRows) {
		diagnosticsJSON = []byte("[]")
	} else if err != nil {
		return nil, err
	}
	diagnostics := []coreapi.PublicationReferenceDiagnostic{}
	if err = json.Unmarshal(diagnosticsJSON, &diagnostics); err != nil {
		return nil, err
	}
	detail.ReferenceDiagnostics = &diagnostics
	detail.DiagnosticsTruncated = &diagnosticsTruncated
	tag := `"` + digest(row.version+string(row.manifest)+string(diagnosticsJSON)) + `"`
	return &projectResponse{status: 200, body: detail, etag: tag}, nil
}

// resolvedNavigationLabel chooses the display label for one manifest navigation
// node under targetLocale: an explicit per-locale override wins, manual pages
// in non-default locales fall back to the pinned document title in that locale,
// and everything else preserves the base authored label.
func resolvedNavigationLabel(labels *map[string]string, targetLocale, defaultLocale, baseLabel, docTitle string, isPage bool) string {
	targetKey := normalizeLocale(targetLocale)
	if labels != nil {
		if exact, ok := (*labels)[targetLocale]; ok && strings.TrimSpace(exact) != "" {
			return exact
		}
		for loc, val := range *labels {
			if normalizeLocale(loc) == targetKey && strings.TrimSpace(val) != "" {
				return val
			}
		}
	}
	if isPage && docTitle != "" && targetKey != normalizeLocale(defaultLocale) {
		return docTitle
	}
	return baseLabel
}

func countReservedManifestNodes(list []coreapi.SiteNavigationNode, visible map[string]visibleNavItem) int {
	total := 0
	for i := range list {
		n := &list[i]
		switch n.Kind {
		case "group":
			total++
			if !n.Children.IsNull() {
				children, _ := n.Children.Get()
				total += countReservedManifestNodes(children, visible)
			}
		case "page":
			docID, _ := navScope(n.DocumentId)
			if _, ok := visible[docID]; docID == "" || !ok {
				continue
			}
			total++
			if !n.Children.IsNull() {
				children, _ := n.Children.Get()
				total += countReservedManifestNodes(children, visible)
			}
		}
	}
	return total
}

func subtreeHasVisibleDoc(node *subtreeSpaceNode, visible map[string]visibleNavItem) bool {
	if node == nil {
		return false
	}
	if node.Kind == "document" && node.DocumentID != nil {
		if _, ok := visible[*node.DocumentID]; ok {
			return true
		}
	}
	for _, child := range node.Children {
		if subtreeHasVisibleDoc(child, visible) {
			return true
		}
	}
	return false
}

func expandSubtreeForManifest(
	subtreeNodeID, subtreeLabel string,
	depth int,
	tree *navigationSubtree,
	visible map[string]visibleNavItem,
	docRoutes map[string]string,
	basePath, targetLocale, fallbackLocale string,
	seenNode, reservedIDs map[string]bool,
	budget *int,
	claimRoute func(document, target, route string) bool,
) ([]map[string]any, bool) {
	if tree == nil || len(tree.ExpandSeeds) == 0 || *budget <= 0 {
		return nil, true
	}
	anyVisible := false
	for _, seed := range tree.ExpandSeeds {
		if subtreeHasVisibleDoc(seed, visible) {
			anyVisible = true
			break
		}
	}
	if !anyVisible {
		return nil, true
	}

	var flattenVisible func(list []*subtreeSpaceNode) ([]map[string]any, bool)
	flattenVisible = func(list []*subtreeSpaceNode) ([]map[string]any, bool) {
		var out []map[string]any
		for _, node := range list {
			if *budget <= 0 {
				break
			}
			if node.Kind == "folder" {
				flat, ok := flattenVisible(node.Children)
				if !ok {
					return nil, false
				}
				out = append(out, flat...)
				continue
			}
			if node.DocumentID == nil {
				continue
			}
			docID := *node.DocumentID
			if item, ok := visible[docID]; ok {
				*budget--
				childID := uniqueGeneratedNavID(seenNode, reservedIDs, subtreeNodeID, docID)
				if !claimRoute(docID, targetLocale, manifestRoute(basePath, targetLocale, docRoutes[docID])) {
					return nil, false
				}
				out = append(out, map[string]any{
					"kind":   "page",
					"id":     childID,
					"label":  item.title,
					"target": map[string]any{"kind": item.kind, "documentId": docID},
				})
			}
			if *budget > 0 && len(node.Children) > 0 {
				flat, ok := flattenVisible(node.Children)
				if !ok {
					return nil, false
				}
				out = append(out, flat...)
			}
		}
		return out, true
	}

	var expandVisible func(list []*subtreeSpaceNode, curDepth int) ([]map[string]any, bool)
	expandVisible = func(list []*subtreeSpaceNode, curDepth int) ([]map[string]any, bool) {
		if curDepth >= maxNavigationDepth {
			return flattenVisible(list)
		}
		var out []map[string]any
		for _, node := range list {
			if *budget <= 0 {
				break
			}
			if node.Kind == "folder" {
				if !subtreeHasVisibleDoc(node, visible) {
					continue
				}
				if *budget >= 2 {
					*budget--
					children, ok := expandVisible(node.Children, curDepth+1)
					if !ok {
						return nil, false
					}
					if len(children) == 0 {
						*budget++
						continue
					}
					gid := uniqueGeneratedNavID(seenNode, reservedIDs, subtreeNodeID, node.ID)
					label := resolveSubtreeFolderLabel(node.Name, node.Labels, targetLocale, tree.SpaceDefaultLocale, fallbackLocale, node.ID)
					out = append(out, map[string]any{
						"kind":     "group",
						"id":       gid,
						"label":    label,
						"children": children,
					})
				} else {
					flat, ok := flattenVisible(node.Children)
					if !ok {
						return nil, false
					}
					out = append(out, flat...)
				}
				continue
			}
			if node.Kind == "document" && node.DocumentID != nil {
				docID := *node.DocumentID
				item, ok := visible[docID]
				if !ok {
					promoted, ok := expandVisible(node.Children, curDepth)
					if !ok {
						return nil, false
					}
					out = append(out, promoted...)
					continue
				}
				*budget--
				pid := uniqueGeneratedNavID(seenNode, reservedIDs, subtreeNodeID, docID)
				if !claimRoute(docID, targetLocale, manifestRoute(basePath, targetLocale, docRoutes[docID])) {
					return nil, false
				}
				entry := map[string]any{
					"kind":   "page",
					"id":     pid,
					"label":  item.title,
					"target": map[string]any{"kind": item.kind, "documentId": docID},
				}
				if *budget > 0 && len(node.Children) > 0 {
					children, ok := expandVisible(node.Children, curDepth+1)
					if !ok {
						return nil, false
					}
					if len(children) > 0 {
						entry["children"] = children
					}
				}
				out = append(out, entry)
			}
		}
		return out, true
	}

	if depth >= maxNavigationDepth || *budget == 1 {
		return flattenVisible(tree.ExpandSeeds)
	}
	*budget--
	children, ok := expandVisible(tree.ExpandSeeds, depth+1)
	if !ok {
		return nil, false
	}
	if len(children) == 0 {
		*budget++
		return nil, true
	}
	return []map[string]any{{
		"kind":     "group",
		"id":       subtreeNodeID,
		"label":    subtreeLabel,
		"children": children,
	}}, true
}

func (s *projectSession) deletePublication(site, publication string) (*projectResponse, error) {
	row, reject, err := s.buildScope(site, publication, true)
	if reject != nil || err != nil {
		return reject, err
	}
	_ = row
	var inUse bool
	err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM sites WHERE id=$1 AND current_publication_id=$2)
		OR EXISTS(SELECT 1 FROM site_deactivations WHERE site_id=$1 AND publication_id=$2)
		OR EXISTS(SELECT 1 FROM site_activation_heads h JOIN publication_builds b ON b.id=h.build_id WHERE h.site_id=$1 AND b.publication_id=$2)`, site, publication).Scan(&inUse)
	if err != nil {
		return nil, err
	}
	if inUse {
		return problem("PUBLICATION_IN_USE"), nil
	}
	var building bool
	err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM publication_builds WHERE site_id=$1 AND publication_id=$2 AND state IN ('queued','resolving','validating','building'))`, site, publication).Scan(&building)
	if err != nil {
		return nil, err
	}
	if building {
		return problem("PUBLICATION_BUILD_IN_PROGRESS"), nil
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.publication_delete_confirmed', 'true', true)`); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT id FROM publication_builds WHERE site_id=$1 AND publication_id=$2 ORDER BY id COLLATE "C" FOR UPDATE`, site, publication)
	if err != nil {
		return nil, err
	}
	var buildIDs []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		buildIDs = append(buildIDs, id)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	keys, err := s.deleteBuildsRows(site, buildIDs)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE publication_activations SET previous_publication_id=NULL, previous_build_id=NULL WHERE site_id=$1 AND previous_publication_id=$2`, site, publication); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE publication_rollbacks SET previous_publication_id=NULL, previous_build_id=NULL WHERE site_id=$1 AND previous_publication_id=$2`, site, publication); err != nil {
		return nil, err
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`DELETE FROM publication_rollbacks WHERE site_id=$1 AND publication_id=$2`, []any{site, publication}},
		{`DELETE FROM publication_activations WHERE site_id=$1 AND publication_id=$2`, []any{site, publication}},
		{`DELETE FROM publication_build_intents WHERE site_id=$1 AND publication_id=$2`, []any{site, publication}},
		{`DELETE FROM publication_build_requests WHERE publication_id=$1`, []any{publication}},
		{`DELETE FROM site_preview_requests WHERE preview_id IN (SELECT id FROM site_previews WHERE site_id=$1 AND publication_id=$2)`, []any{site, publication}},
		{`DELETE FROM site_previews WHERE site_id=$1 AND publication_id=$2`, []any{site, publication}},
		{`DELETE FROM publication_reference_diagnostics WHERE publication_id=$1`, []any{publication}},
		{`DELETE FROM publication_faq_payloads WHERE publication_id=$1`, []any{publication}},
		{`DELETE FROM publication_api_payloads WHERE publication_id=$1`, []any{publication}},
		{`DELETE FROM publication_create_requests WHERE site_id=$1 AND publication_id=$2`, []any{site, publication}},
		{`DELETE FROM publications WHERE site_id=$1 AND id=$2`, []any{site, publication}},
	} {
		if _, err = s.tx.Exec(s.ctx, stmt.sql, stmt.args...); err != nil {
			return nil, err
		}
	}
	s.scheduleArtifactObjectCleanup(keys)
	return &projectResponse{status: http.StatusNoContent}, nil
}
