package core

// P3-T018 cross-site publication freezing (ADR-049 D1–D6, contract V2).
//
// A source snapshot keeps the author's exact KDoc bytes internally and freezes
// one decision for every cross-site occurrence: either an opaque navigate
// handle plus the target access mode, or author text plus an internal
// diagnostic. The distributable Reader manifest is a text-only projection; it
// never carries a target Site, Document, route, title or access decision.
//
// Target availability is observed once per target Site inside this snapshot
// transaction. The observation is diagnostic only: runtime navigation re-reads
// the current source and target Active heads, and a later target change never
// rewrites a frozen source artifact.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

const crossSiteHandleBytes = 32

type crossSiteTargetDocument struct {
	route string
	body  map[string]any
}

type crossSiteTargetState struct {
	exists      bool
	project     string
	deactivated bool
	published   bool
	access      string
	entrypoint  bool
	documents   map[string]map[string]crossSiteTargetDocument
}

type crossSiteFreezer struct {
	ctx          context.Context
	tx           pgx.Tx
	project      string
	sourceSite   string
	sourceAccess string
	targets      map[string]*crossSiteTargetState
	handles      map[string]bool
	textOnly     int
}

func newCrossSiteFreezer(ctx context.Context, tx pgx.Tx, project, sourceSite, sourceAccess string) *crossSiteFreezer {
	return &crossSiteFreezer{
		ctx: ctx, tx: tx, project: project, sourceSite: sourceSite,
		sourceAccess: sourceAccess,
		targets:      map[string]*crossSiteTargetState{},
		handles:      map[string]bool{},
	}
}

func (f *crossSiteFreezer) newHandle() string {
	for {
		value := make([]byte, crossSiteHandleBytes)
		if _, err := io.ReadFull(rand.Reader, value); err != nil {
			panic(err)
		}
		handle := hex.EncodeToString(value)
		if !f.handles[handle] {
			f.handles[handle] = true
			return handle
		}
	}
}

// target loads one target Site's current serving context once per snapshot.
// A missing/deactivated Site without a head is a normal unavailable target,
// not a storage error; an unreadable head is also treated as unavailable
// because the freeze result is only an internal diagnostic.
func (f *crossSiteFreezer) target(site string) (*crossSiteTargetState, error) {
	if state, ok := f.targets[site]; ok {
		return state, nil
	}
	state := &crossSiteTargetState{documents: map[string]map[string]crossSiteTargetDocument{}}
	f.targets[site] = state
	var publication *string
	var project, serving, lifecycle string
	err := f.tx.QueryRow(f.ctx, `SELECT project_id,lifecycle,serving_state,current_publication_id FROM sites WHERE id=$1`, site).
		Scan(&project, &lifecycle, &serving, &publication)
	if errors.Is(err, pgx.ErrNoRows) {
		return state, nil
	}
	if err != nil {
		return nil, err
	}
	state.exists = true
	state.project = project
	state.deactivated = serving == "deactivated"
	// Project/Space archive keeps an already serving Site readable; only an
	// explicit deactivation or a missing head removes a target.
	_ = lifecycle
	var entries int
	if err = f.tx.QueryRow(f.ctx, `SELECT count(*) FROM site_entrypoints WHERE site_id=$1 AND state='active' AND verified`, site).Scan(&entries); err != nil {
		return nil, err
	}
	state.entrypoint = entries > 0
	if publication == nil || *publication == "" {
		return state, nil
	}
	var manifest []byte
	err = f.tx.QueryRow(f.ctx, `SELECT manifest FROM publications WHERE id=$1 AND site_id=$2`, *publication, site).Scan(&manifest)
	if errors.Is(err, pgx.ErrNoRows) {
		return state, nil
	}
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Site struct {
			Access struct {
				Mode string `json:"mode"`
			} `json:"access"`
		} `json:"site"`
		Documents []struct {
			DocumentID string `json:"documentId"`
			Route      string `json:"route"`
			Locale     struct {
				Target string `json:"target"`
			} `json:"locale"`
			Body map[string]any `json:"body"`
		} `json:"documents"`
	}
	if json.Unmarshal(manifest, &parsed) != nil {
		return state, nil
	}
	state.published = true
	state.access = parsed.Site.Access.Mode
	for _, document := range parsed.Documents {
		key := normalizeLocale(document.Locale.Target)
		if state.documents[key] == nil {
			state.documents[key] = map[string]crossSiteTargetDocument{}
		}
		state.documents[key][document.DocumentID] = crossSiteTargetDocument{route: document.Route, body: document.Body}
	}
	return state, nil
}

// decide returns the internal frozen decision for one occurrence. It never
// resolves a route or URL; navigation is assembled only at request time from
// the target entrypoint registry and the current target Active head.
func (f *crossSiteFreezer) decide(link kdoc.CrossSiteLink, requestLocale string) (map[string]any, error) {
	target := map[string]any{"siteId": link.Target.SiteID, "documentId": link.Target.DocumentID}
	if link.Target.BlockID != "" {
		target["blockId"] = link.Target.BlockID
	}
	decision := map[string]any{
		"sourceBlockId": link.SourceBlockID, "pointer": link.Pointer, "target": target,
	}
	if link.OccurrenceID != "" {
		decision["occurrenceId"] = link.OccurrenceID
	}
	text := func(code string) map[string]any {
		f.textOnly++
		decision["outcome"] = "text"
		decision["diagnostic"] = code
		return decision
	}
	if link.Target.SiteID == f.sourceSite {
		return text("same_site"), nil
	}
	state, err := f.target(link.Target.SiteID)
	if err != nil {
		return nil, err
	}
	switch {
	case !state.exists || state.project != f.project:
		return text("unavailable"), nil
	case state.deactivated:
		return text("target_stopped"), nil
	case !state.published:
		return text("target_unpublished"), nil
	}
	locale := normalizeLocale(requestLocale)
	document, present := state.documents[locale][link.Target.DocumentID]
	if !present {
		for key, entries := range state.documents {
			for id := range entries {
				if id == link.Target.DocumentID && key != locale {
					return text("locale_unavailable"), nil
				}
			}
		}
		return text("target_unpublished"), nil
	}
	if link.Target.BlockID != "" && !hasBlockId(document.body, link.Target.BlockID) {
		return text("anchor_unavailable"), nil
	}
	if !state.entrypoint {
		return text("entrypoint_unavailable"), nil
	}
	if state.access != "public" && state.access != "restricted" {
		return text("unavailable"), nil
	}
	// ADR-049 D2: a public source never discloses a restricted target. The
	// occurrence keeps only the author's text and an internal warning.
	if f.sourceAccess == "public" && state.access == "restricted" {
		return text("incompatible_access"), nil
	}
	decision["outcome"] = "navigate"
	decision["handle"] = f.newHandle()
	decision["targetAccess"] = state.access
	return decision, nil
}

// sourceFreeze is one fixed source entry plus its internal decisions.
type sourceFreeze struct {
	kind, id, requestLocale string
	revision                int64
	body                    map[string]any
	links                   []map[string]any
	readerLinks             []map[string]any
}

// freeze validates a read-only V2 body and freezes every cross-site occurrence.
// The returned body is the distributable V1 projection; the caller keeps the
// original body in sourceFreeze. A body without cross-site syntax is returned
// unchanged and contributes no links.
func (f *crossSiteFreezer) freeze(kind, id, requestLocale string, revision int64, body map[string]any, readerPointerBase string) (*sourceFreeze, error) {
	source := &sourceFreeze{kind: kind, id: id, requestLocale: requestLocale, revision: revision, body: body, links: []map[string]any{}}
	if body["version"] != float64(2) {
		return source, nil
	}
	if verdict, issues := kdoc.NewFormalV2().Validate(body); verdict != kdoc.VerdictValid {
		if len(issues) > 0 {
			return nil, &kdocIssueError{pointer: issues[0].Path, code: issues[0].Code}
		}
		return nil, &kdocIssueError{pointer: "/body", code: "inconsistent"}
	}
	discovered, issues := kdoc.InspectCrossSiteDocumentLinks(body)
	if len(issues) > 0 {
		return nil, &kdocIssueError{pointer: issues[0].Path, code: issues[0].Code}
	}
	for _, link := range discovered {
		decision, err := f.decide(link, requestLocale)
		if err != nil {
			return nil, err
		}
		source.links = append(source.links, decision)
		if decision["outcome"] == "navigate" {
			readerLink := map[string]any{
				"pointer": readerPointerBase + link.ReaderPointer,
				"handle":  decision["handle"],
			}
			// Inline occurrences always carry the run count in the shared
			// TS/Go projection contract (a single run is 1); block references
			// have no occurrence and omit it.
			if link.RunCount > 0 {
				readerLink["runCount"] = link.RunCount
			}
			source.readerLinks = append(source.readerLinks, readerLink)
		}
	}
	return source, nil
}

// kdocIssueError carries a validation location into the existing snapshot
// inconsistency envelope without inventing a new API shape.
type kdocIssueError struct {
	pointer, code string
}

func (e *kdocIssueError) Error() string {
	return "invalid stored cross-site KDoc: " + e.pointer + " " + e.code
}

func (e *kdocIssueError) snapshot() *projectResponse {
	return snapshotIssues([2]string{e.pointer, "inconsistent"})
}

// crossSiteRejection maps an invalid stored V2 body to the existing snapshot
// inconsistency envelope; invalid stored content is a source-side failure, not
// an unavailable target warning.
func crossSiteRejection(err error) *projectResponse {
	var issue *kdocIssueError
	if errors.As(err, &issue) {
		return issue.snapshot()
	}
	return nil
}

// rebaseReaderLinks moves body-relative pointers (snippets are frozen before
// their final manifest index is known) onto the absolute Reader manifest path.
func (s *sourceFreeze) rebaseReaderLinks(prefix string) {
	for _, link := range s.readerLinks {
		pointer, _ := link["pointer"].(string)
		link["pointer"] = prefix + pointer
	}
}

// candidateSource lowers one frozen source into the server-private candidate
// source entry. Bodies stay editorial; only the candidate sees them.
func (s *sourceFreeze) candidateSource() map[string]any {
	return map[string]any{
		"kind": s.kind, "id": s.id, "revision": s.revision,
		"requestLocale": s.requestLocale, "body": s.body, "links": s.links,
	}
}

// handleIndex is the runtime lookup projection over navigate decisions. It is
// stored beside (not inside) the candidate bytes and never distributed.
func handleIndex(sources []*sourceFreeze) []map[string]any {
	handles := []map[string]any{}
	for _, source := range sources {
		for _, link := range source.links {
			if link["outcome"] != "navigate" {
				continue
			}
			target := link["target"].(map[string]any)
			entry := map[string]any{
				"handle": link["handle"], "sourceKind": source.kind, "sourceId": source.id,
				"revision": source.revision, "requestLocale": source.requestLocale,
				"targetSiteId": target["siteId"], "targetDocumentId": target["documentId"],
				"targetAccess": link["targetAccess"],
			}
			if block, ok := target["blockId"].(string); ok && block != "" {
				entry["targetBlockId"] = block
			}
			handles = append(handles, entry)
		}
	}
	sort.Slice(handles, func(i, j int) bool { return handles[i]["handle"].(string) < handles[j]["handle"].(string) })
	return handles
}

// faqPayloadFreeze wraps a projected V1 FAQ payload in the V2 reader envelope
// only when the answer carries cross-site entries. A V2 answer with no
// navigable entry still uses the V2 envelope so the reader can distinguish it
// from a legacy payload without relying on hidden fields.
func faqPayloadFreeze(payload map[string]any, source *sourceFreeze) ([]byte, error) {
	if source.body["version"] != float64(2) && len(source.readerLinks) == 0 {
		return json.Marshal(payload)
	}
	return json.Marshal(map[string]any{
		"schema": "faq-payload", "version": 2,
		"payload": payload, "links": source.readerLinks,
	})
}

// crossSiteManifestMarshal returns the exact bytes stored in publications and
// embedded as the Reader V2 inner manifest. Both must be semantically equal;
// using one marshal keeps the Worker comparison deterministic.
func crossSiteManifestMarshal(manifest map[string]any) ([]byte, error) {
	return json.Marshal(manifest)
}

// readerBytes builds the distributable Reader V2 payload. It is the exact
// build artifact manifest.json; no candidate field is reachable from it.
func readerBytes(manifest map[string]any, links []map[string]any) ([]byte, string, error) {
	if links == nil {
		links = []map[string]any{}
	}
	raw, err := json.Marshal(map[string]any{
		"schema": "publication", "version": 2, "manifest": manifest, "links": links,
	})
	if err != nil {
		return nil, "", err
	}
	return raw, digest(string(raw)), nil
}

// insertCrossSiteCandidate stores the server-private candidate and the exact
// Reader bytes. The Publication row itself stays immutable.
func (s *projectSession) insertCrossSiteCandidate(publication, site, project string, sources []*sourceFreeze, manifest map[string]any, textOnly int) error {
	candidateSources := make([]map[string]any, 0, len(sources))
	readerLinks := []map[string]any{}
	for _, source := range sources {
		candidateSources = append(candidateSources, source.candidateSource())
		// FAQ entries carry their own opaque links inside the FAQ payload V2;
		// documents and fixed snippets expose them in the Reader manifest.
		if source.kind != "faq" {
			readerLinks = append(readerLinks, source.readerLinks...)
		}
	}
	reader, readerSHA, err := readerBytes(manifest, readerLinks)
	if err != nil {
		return err
	}
	candidate := map[string]any{
		"schema": "publication-candidate", "version": 2,
		"projectId": project, "siteId": site, "publicationId": publication,
		"readerSha256": readerSHA, "sources": candidateSources,
	}
	encoded, err := json.Marshal(candidate)
	if err != nil {
		return err
	}
	handles, err := json.Marshal(handleIndex(sources))
	if err != nil {
		return err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO publication_cross_site_candidates(publication_id,site_id,project_id,reader_sha256,candidate,reader,text_only_count,handles)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
		publication, site, project, readerSHA, encoded, reader, textOnly, handles)
	return err
}

// targetReaderRoute resolves the current target head's exact route for one
// frozen target identity. It is shared by the runtime follow/arrive decisions.
func targetReaderRoute(manifest map[string]any, document, locale, block string) (string, map[string]any, bool) {
	documents, _ := manifest["documents"].([]any)
	key := normalizeLocale(locale)
	for _, item := range documents {
		entry, _ := item.(map[string]any)
		if entry == nil || entry["documentId"] != document {
			continue
		}
		localeValue, _ := entry["locale"].(map[string]any)
		if localeValue == nil || normalizeLocale(stringValue(localeValue["target"])) != key {
			continue
		}
		route, _ := entry["route"].(string)
		body, _ := entry["body"].(map[string]any)
		return route, body, true
	}
	return "", nil, false
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}
