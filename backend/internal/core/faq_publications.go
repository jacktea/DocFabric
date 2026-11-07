package core

import (
	"encoding/json"
	"errors"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P5-T004: FAQ sources are independent of the Space document pool (ADR-034).
// A faq_category source selects Project-owned category memberships; the same
// FAQ identity selected through several categories deduplicates by faqId and
// never becomes a Document, a Space membership or a second FAQ. This file
// recomputes the candidate set and the per-target approved-revision funnel
// shared by draft resolution, snapshots and the Audience risk report.

type faqCategoryRef struct {
	id        string
	name      string
	sortOrder int
}

// faqSourceSet is the stored-state-free candidate view of one Site's
// faq_category sources. Archived categories stay observable through
// archivedCategories but contribute no candidate.
type faqSourceSet struct {
	present    bool
	candidates map[string]bool
	categories map[string][]faqCategoryRef
	perEntry   map[int]int
	raw        int
	archived   []string
}

func (s *projectSession) faqSourceCandidates(project string, entries []coreapi.SiteSource) (faqSourceSet, error) {
	set := faqSourceSet{
		candidates: map[string]bool{},
		categories: map[string][]faqCategoryRef{},
		perEntry:   map[int]int{},
		archived:   []string{},
	}
	archivedSeen := map[string]bool{}
	for i := range entries {
		e := &entries[i]
		if e.Kind != "faq_category" {
			continue
		}
		set.present = true
		if e.CategoryId.IsNull() {
			// Validation rejects this at write time; a stored malformed row
			// cannot resolve any candidate.
			continue
		}
		category, err := e.CategoryId.Get()
		if err != nil || !idPattern.MatchString(category) {
			continue
		}
		var name, lifecycle string
		var order int
		err = s.tx.QueryRow(s.ctx, `SELECT name,lifecycle,sort_order FROM faq_categories WHERE id=$1 AND project_id=$2`, category, project).Scan(&name, &lifecycle, &order)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return set, err
		}
		if lifecycle == "archived" {
			if !archivedSeen[category] {
				archivedSeen[category] = true
				set.archived = append(set.archived, category)
			}
			continue
		}
		ref := faqCategoryRef{id: category, name: name, sortOrder: order}
		rows, err := s.tx.Query(s.ctx, `SELECT faq_id FROM faq_category_assignments WHERE category_id=$1 ORDER BY faq_id COLLATE "C"`, category)
		if err != nil {
			return set, err
		}
		count := 0
		for rows.Next() {
			var faq string
			if err := rows.Scan(&faq); err != nil {
				rows.Close()
				return set, err
			}
			if !set.candidates[faq] {
				set.candidates[faq] = true
				set.categories[faq] = []faqCategoryRef{}
			}
			appendCategory := true
			for _, existing := range set.categories[faq] {
				if existing.id == ref.id {
					appendCategory = false
					break
				}
			}
			if appendCategory {
				set.categories[faq] = append(set.categories[faq], ref)
			}
			count++
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return set, err
		}
		rows.Close()
		set.perEntry[i] = count
		set.raw += count
	}
	for faq := range set.categories {
		sort.Slice(set.categories[faq], func(i, j int) bool {
			left, right := set.categories[faq][i], set.categories[faq][j]
			if left.sortOrder != right.sortOrder {
				return left.sortOrder < right.sortOrder
			}
			if left.name != right.name {
				return left.name < right.name
			}
			return left.id < right.id
		})
	}
	return set, nil
}

// faqPin is one visible (identity, target locale) result fixed to the exact
// approved revision that publishes.
type faqPin struct {
	faq        string
	target     string
	actual     string
	fallback   bool
	revision   int64
	question   string
	audience   string
	applicable []string
	answer     map[string]any
	categories []faqCategoryRef
	route      string
}

// faqFunnel is the P5-T004 materialization: exact approved FAQ revisions per
// configured target Locale with the frozen hide/fallback policy, mirroring
// the ADR-021 Document funnel without touching any Document or Space state.
type faqFunnel struct {
	pinned  map[string]map[string]*faqPin
	hidden  map[string][]map[string]any
	summary coreapi.PublicationSnapshotFaqSummary
	ids     []string
	set     faqSourceSet
}

type faqVariantInfo struct {
	state      string
	approved   bool
	revision   int64
	question   string
	audience   string
	applicable []string
}

func (s *projectSession) resolveFaqFunnel(project string, draft coreapi.SiteDraft, set faqSourceSet) (*faqFunnel, error) {
	f := &faqFunnel{
		pinned: map[string]map[string]*faqPin{},
		hidden: map[string][]map[string]any{},
		summary: coreapi.PublicationSnapshotFaqSummary{
			RawReferences:      set.raw,
			DedupedCandidates:  len(set.candidates),
			ArchivedCategories: set.archived,
		},
		set: set,
	}
	ids := make([]string, 0, len(set.candidates))
	for faq := range set.candidates {
		ids = append(ids, faq)
	}
	sort.Strings(ids)
	f.ids = ids
	if len(ids) == 0 {
		return f, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT fv.faq_id,fv.locale,fv.editorial_state,fv.approved_revision,
 fr.question,fr.audience,fr.applicable_product_version_ids
 FROM faq_variants fv
 LEFT JOIN faq_revisions fr ON fr.faq_id=fv.faq_id AND fr.locale=fv.locale AND fr.revision_no=fv.approved_revision
 WHERE fv.faq_id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	variants := map[string]map[string]faqVariantInfo{}
	for rows.Next() {
		var faq, locale, state string
		var approved *int64
		var question, audience *string
		var applicability *[]byte
		if err := rows.Scan(&faq, &locale, &state, &approved, &question, &audience, &applicability); err != nil {
			rows.Close()
			return nil, err
		}
		key := normalizeLocale(locale)
		if variants[key] == nil {
			variants[key] = map[string]faqVariantInfo{}
		}
		info := faqVariantInfo{state: state}
		if approved != nil {
			info.approved = true
			info.revision = *approved
		}
		if question != nil {
			info.question = *question
		}
		if audience != nil {
			info.audience = *audience
		}
		if applicability != nil {
			_ = json.Unmarshal(*applicability, &info.applicable)
		}
		variants[key][faq] = info
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	defaultKey := normalizeLocale(draft.DefaultLocale)
	productVersion := ""
	if !draft.ProductVersionId.IsNull() {
		productVersion, _ = draft.ProductVersionId.Get()
	}
	covers := func(info faqVariantInfo) bool {
		if productVersion == "" {
			return true
		}
		for _, candidate := range info.applicable {
			if candidate == productVersion {
				return true
			}
		}
		return false
	}
	native := func(faq, key string) *faqVariantInfo {
		info, has := variants[key][faq]
		if !has || info.state == "archived" || !info.approved || !covers(info) {
			return nil
		}
		return &info
	}
	fallbackLocale := ""
	if !draft.FallbackLocale.IsNull() {
		fallbackLocale, _ = draft.FallbackLocale.Get()
	}
	fallbackUsable := map[string]bool{}
	if draft.MissingLocalePolicy == "fallback" && normalizeLocale(fallbackLocale) == defaultKey {
		for _, faq := range ids {
			if native(faq, defaultKey) != nil {
				fallbackUsable[faq] = true
			}
		}
	}
	for _, target := range draft.EnabledLocales {
		key := normalizeLocale(target)
		f.pinned[key] = map[string]*faqPin{}
		for _, faq := range ids {
			if info := native(faq, key); info != nil {
				f.pinned[key][faq] = &faqPin{
					faq: faq, target: target, actual: target, revision: info.revision,
					question: info.question, audience: info.audience,
					applicable: info.applicable, categories: set.categories[faq],
				}
				f.summary.Visible++
				continue
			}
			if key != defaultKey && fallbackUsable[faq] {
				info := native(faq, defaultKey)
				f.pinned[key][faq] = &faqPin{
					faq: faq, target: target, actual: draft.DefaultLocale, fallback: true,
					revision: info.revision, question: info.question, audience: info.audience,
					applicable: info.applicable, categories: set.categories[faq],
				}
				f.summary.Visible++
				f.summary.Fallback++
				continue
			}
			info, has := variants[key][faq]
			switch {
			case !has:
				f.summary.HiddenMissingLocale++
			case info.state == "archived":
				f.summary.ExcludedArchivedVariant++
			case !info.approved:
				f.summary.HiddenNoApprovedRevision++
			default:
				f.summary.ExcludedVersionMismatch++
			}
			f.summary.Hidden++
			f.hidden[key] = append(f.hidden[key], map[string]any{
				"kind": "faq", "scope": "project", "projectId": project,
				"faqId": faq, "targetLocale": target,
				"reason": "missing_approved_translation",
			})
		}
	}
	return f, nil
}

// faqSourceResolution maps the FAQ funnel onto the additive draft-resolution
// summary. It reuses the exact snapshot computation so preview and build
// cannot drift.
func faqSourceResolution(summary coreapi.PublicationSnapshotFaqSummary) coreapi.SiteSourceFaqResolution {
	archived := summary.ArchivedCategories
	if archived == nil {
		archived = []string{}
	}
	return coreapi.SiteSourceFaqResolution{
		RawReferences:            summary.RawReferences,
		DedupedCandidates:        summary.DedupedCandidates,
		Visible:                  summary.Visible,
		Fallback:                 summary.Fallback,
		Hidden:                   summary.Hidden,
		HiddenMissingLocale:      summary.HiddenMissingLocale,
		HiddenNoApprovedRevision: summary.HiddenNoApprovedRevision,
		ExcludedVersionMismatch:  summary.ExcludedVersionMismatch,
		ExcludedArchivedVariant:  summary.ExcludedArchivedVariant,
		ArchivedCategories:       archived,
	}
}

// faqPayloadRow is one immutable artifact resource fixed by the snapshot
// transaction (ADR-034). Path/locale use the target Locale so two targets
// falling back to the same revision cannot collide on one artifact path.
type faqPayloadRow struct {
	faq     string
	locale  string
	path    string
	sha256  string
	content []byte
}
