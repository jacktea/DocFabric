package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// listCrossSiteDocumentTargets answers the P3-T019 author picker (ADR-049 D1/D2).
// Sites and Documents are filtered by the caller's effective read access before
// any pairing, counting or pagination; hidden, foreign and missing targets
// produce no item, no count and no distinguishable response. `published` is an
// availability hint for the requested locale read from the target Site's
// current Publication manifest and grants nothing.
func (s *projectSession) listCrossSiteDocumentTargets(id string, q url.Values) (*projectResponse, error) {
	project := id
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	locale := q.Get("locale")
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	rawKeyword := q.Get("query")
	if !utf8.ValidString(rawKeyword) || utf8.RuneCountInString(rawKeyword) > 200 || strings.ContainsRune(rawKeyword, 0) {
		return invalid("/query"), nil
	}
	keyword := strings.ToLower(strings.TrimSpace(rawKeyword))
	consuming := q.Get("consumingSiteId")
	if _, present := q["consumingSiteId"]; present && !idPattern.MatchString(consuming) {
		return invalid("/consumingSiteId"), nil
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	// loadProject holds the Organization generation lock through commit, so a
	// page or a new snapshot cannot race an ACL change in this transaction.
	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}
	// The scope binds the cursor to the exact query, Locale and exclusion.
	filters := url.Values{}
	filters.Set("locale", locale)
	if consuming != "" {
		filters.Set("consumingSiteId", consuming)
	}
	if keyword != "" {
		filters.Set("query", keyword)
	}
	scope := filters.Encode()
	items := []coreapi.CrossSiteDocumentTargetChoice{}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if cursor, ok := q["cursor"]; ok {
		var principal, savedProject, savedScope string
		var savedLimit int
		var savedGeneration int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at FROM cross_site_target_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursor[0]).Scan(&principal, &savedProject, &savedScope, &savedLimit, &savedGeneration, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if principal != s.principal || savedProject != project || savedScope != scope || savedLimit != limit || savedGeneration != generation {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	} else {
		items, err = s.buildCrossSiteTargets(project, locale, consuming, keyword)
		if err != nil {
			return nil, err
		}
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	end := min(offset+limit, len(items))
	result := coreapi.CrossSiteDocumentTargetPage{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO cross_site_target_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, handle, s.principal, project, scope, limit, generation, data, end, expiry); err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM cross_site_target_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

type crossSiteTargetSite struct {
	id, name, serving string
	publication       string
}

func (s *projectSession) buildCrossSiteTargets(project, locale, consuming, keyword string) ([]coreapi.CrossSiteDocumentTargetChoice, error) {
	// Site read is Project membership; the optional consuming Site is hidden
	// before pairing. An unknown exclusion simply removes nothing.
	rows, err := s.tx.Query(s.ctx, `SELECT s.id,COALESCE(NULLIF(s.draft->>'name',''),s.id),s.serving_state,COALESCE(s.current_publication_id,'')
	 FROM sites s WHERE s.project_id=$1 AND ($2='' OR s.id<>$2)
	 ORDER BY s.id COLLATE "C" FOR SHARE OF s`, project, consuming)
	if err != nil {
		return nil, err
	}
	sites := []crossSiteTargetSite{}
	for rows.Next() {
		var site crossSiteTargetSite
		if err = rows.Scan(&site.id, &site.name, &site.serving, &site.publication); err != nil {
			rows.Close()
			return nil, err
		}
		sites = append(sites, site)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	// The current Publication manifest decides only the `published` hint. A
	// deactivated Site is honestly reported as not currently served.
	published := map[string]map[string]bool{}
	for _, site := range sites {
		docs := map[string]bool{}
		if site.publication != "" && site.serving != "deactivated" {
			var manifest []byte
			if err = s.tx.QueryRow(s.ctx, `SELECT manifest FROM publications WHERE id=$1 AND site_id=$2`, site.publication, site.id).Scan(&manifest); err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return nil, err
			}
			if manifest != nil {
				var parsed struct {
					Documents []struct {
						DocumentID string `json:"documentId"`
						Locale     struct {
							Target string `json:"target"`
						} `json:"locale"`
					} `json:"documents"`
				}
				if json.Unmarshal(manifest, &parsed) == nil {
					for _, document := range parsed.Documents {
						if normalizeLocale(document.Locale.Target) == locale {
							docs[document.DocumentID] = true
						}
					}
				}
			}
		}
		published[site.id] = docs
	}
	// Documents use the exact same effective-read computation as the document
	// list; unreadable Documents are dropped here, before any pairing.
	docRows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.project_id=$1 ORDER BY d.id COLLATE "C" FOR SHARE OF d,s`, project, s.principal)
	if err != nil {
		return nil, err
	}
	type visibleDocument struct {
		id, space string
	}
	documents := []visibleDocument{}
	for docRows.Next() {
		r, e := scanDocument(docRows)
		if e != nil {
			docRows.Close()
			return nil, e
		}
		if r.role() != "" {
			documents = append(documents, visibleDocument{id: r.id, space: r.space})
		}
	}
	err = docRows.Err()
	docRows.Close()
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(documents))
	spaceIDs := []string{}
	seenSpaces := map[string]bool{}
	for _, document := range documents {
		ids = append(ids, document.id)
		if !seenSpaces[document.space] {
			seenSpaces[document.space] = true
			spaceIDs = append(spaceIDs, document.space)
		}
	}
	titles := map[string]string{}
	if len(ids) > 0 {
		// Prefer the requested Locale; fall back to another Locale title, then
		// the Document ID, so a visible choice never has an empty display name.
		titleRows, e := s.tx.Query(s.ctx, `SELECT document_id,COALESCE(NULLIF(title,''),document_id) FROM (
		 SELECT DISTINCT ON (document_id) document_id,title FROM document_working_copies
		 WHERE document_id=ANY($1) ORDER BY document_id, (locale=$2) DESC, locale COLLATE "C") ranked`, ids, locale)
		if e != nil {
			return nil, e
		}
		for titleRows.Next() {
			var documentID, title string
			if e = titleRows.Scan(&documentID, &title); e != nil {
				titleRows.Close()
				return nil, e
			}
			titles[documentID] = title
		}
		err = titleRows.Err()
		titleRows.Close()
		if err != nil {
			return nil, err
		}
	}
	spaceNames := map[string]string{}
	if len(spaceIDs) > 0 {
		spaceRows, e := s.tx.Query(s.ctx, `SELECT id,COALESCE(NULLIF(name,''),id) FROM spaces WHERE id=ANY($1)`, spaceIDs)
		if e != nil {
			return nil, e
		}
		for spaceRows.Next() {
			var spaceID, name string
			if e = spaceRows.Scan(&spaceID, &name); e != nil {
				spaceRows.Close()
				return nil, e
			}
			spaceNames[spaceID] = name
		}
		err = spaceRows.Err()
		spaceRows.Close()
		if err != nil {
			return nil, err
		}
	}
	items := []coreapi.CrossSiteDocumentTargetChoice{}
	for _, site := range sites {
		siteMatches := keyword == "" || strings.Contains(strings.ToLower(site.name), keyword)
		for _, document := range documents {
			title := titles[document.id]
			if title == "" {
				title = document.id
			}
			if !siteMatches && !strings.Contains(strings.ToLower(document.id), keyword) && !strings.Contains(strings.ToLower(title), keyword) {
				continue
			}
			spaceName := spaceNames[document.space]
			if spaceName == "" {
				spaceName = document.space
			}
			items = append(items, coreapi.CrossSiteDocumentTargetChoice{
				SiteId:        coreapi.Id(site.id),
				SiteName:      coreapi.Name(site.name),
				DocumentId:    coreapi.Id(document.id),
				DocumentTitle: coreapi.Name(title),
				SpaceId:       coreapi.Id(document.space),
				SpaceName:     coreapi.Name(spaceName),
				Published:     published[site.id][document.id],
			})
		}
	}
	return items, nil
}
