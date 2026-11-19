package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P8-T003: project-level content-governance dashboard.
//
// The list is derived per request from the current Document governance
// metadata (P8-T001) and the current-content dependency health (P8-T002). It
// never changes editorial state, a Revision, the Site Draft, a Publication or
// a Core change event. Only the opaque continuation cursor is stored in a
// short-lived snapshot table, with the same principal/scope/permission binding
// as the other list reads.

const (
	governanceNeedsReview = "needs_review"
	governanceExpired     = "expired"
	governanceBroken      = "broken"
	governanceUnassigned  = "unassigned"
)

var governanceIssueTypes = []string{governanceNeedsReview, governanceExpired, governanceBroken, governanceUnassigned}

type governanceFilter struct {
	issueTypes      map[string]bool
	spaceID         string
	ownerSet        bool
	ownerUnassigned bool
	ownerID         string
	editorialState  string
	sort            coreapi.GovernanceSort
	limit           int
}

type governanceEntry struct {
	row         documentRow
	variants    []coreapi.VariantSummary
	broken      int
	unverified  int
	needsReview bool
	expired     bool
	unassigned  bool
}

func (e governanceEntry) affected() bool {
	return e.needsReview || e.expired || e.unassigned || e.broken > 0
}

func (e governanceEntry) hasMarker(marker string) bool {
	switch marker {
	case governanceNeedsReview:
		return e.needsReview
	case governanceExpired:
		return e.expired
	case governanceBroken:
		return e.broken > 0
	case governanceUnassigned:
		return e.unassigned
	}
	return false
}

func nullableGovernanceId(value *string) nullable.Nullable[coreapi.NullableId] {
	result := nullable.NewNullNullable[coreapi.NullableId]()
	if value != nil {
		result = nullable.NewNullableWithValue(coreapi.NullableId(*value))
	}
	return result
}

func nullableGovernanceDate(value *time.Time) nullable.Nullable[coreapi.NullableBusinessDate] {
	result := nullable.NewNullNullable[coreapi.NullableBusinessDate]()
	if value != nil {
		result = nullable.NewNullableWithValue(coreapi.BusinessDate{Time: *value})
	}
	return result
}

func governanceDocumentOf(entry governanceEntry) coreapi.GovernanceDocument {
	return coreapi.GovernanceDocument{
		DocumentId:           coreapi.Id(entry.row.id),
		SpaceId:              coreapi.Id(entry.row.space),
		OwnerUserId:          nullableGovernanceId(entry.row.owner),
		ReviewDate:           nullableGovernanceDate(entry.row.reviewDate),
		ExpirationDate:       nullableGovernanceDate(entry.row.expirationDate),
		NeedsReview:          entry.needsReview,
		Expired:              entry.expired,
		Unassigned:           entry.unassigned,
		BrokenReferences:     entry.broken,
		UnverifiedReferences: entry.unverified,
		Variants:             entry.variants,
	}
}

// governanceFilterFromQuery validates the closed filter surface. Unknown or
// duplicated query parameters are rejected centrally before this function.
func governanceFilterFromQuery(q url.Values) (governanceFilter, *projectResponse, error) {
	filter := governanceFilter{
		issueTypes: map[string]bool{},
		sort:       coreapi.Urgency,
		limit:      50,
	}
	if raw, present := q["issueType"]; present {
		for _, marker := range strings.Split(raw[0], ",") {
			if !slices.Contains(governanceIssueTypes, marker) {
				return filter, invalid("/issueType"), nil
			}
			filter.issueTypes[marker] = true
		}
	}
	if raw, present := q["spaceId"]; present {
		if !idPattern.MatchString(raw[0]) {
			return filter, invalid("/spaceId"), nil
		}
		filter.spaceID = raw[0]
	}
	if raw, present := q["ownerUserId"]; present {
		filter.ownerSet = true
		switch {
		case raw[0] == governanceUnassigned:
			filter.ownerUnassigned = true
		case idPattern.MatchString(raw[0]):
			filter.ownerID = raw[0]
		default:
			return filter, invalid("/ownerUserId"), nil
		}
	}
	if raw, present := q["editorialState"]; present {
		if !slices.Contains([]string{"draft", "in_review", "approved", "archived"}, raw[0]) {
			return filter, invalid("/editorialState"), nil
		}
		filter.editorialState = raw[0]
	}
	if raw, present := q["sort"]; present {
		value := coreapi.GovernanceSort(raw[0])
		if !value.Valid() {
			return filter, invalid("/sort"), nil
		}
		filter.sort = value
	}
	if raw, present := q["limit"]; present {
		limit, err := strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return filter, invalid("/limit"), nil
		}
		filter.limit = limit
	}
	return filter, nil, nil
}

func (f governanceFilter) scope() string {
	markers := make([]string, 0, len(f.issueTypes))
	for marker := range f.issueTypes {
		markers = append(markers, marker)
	}
	sort.Strings(markers)
	owner := ""
	if f.ownerSet {
		owner = "unassigned"
		if !f.ownerUnassigned {
			owner = f.ownerID
		}
	}
	return strings.Join([]string{
		strings.Join(markers, ","), f.spaceID, owner, f.editorialState, string(f.sort),
	}, "|")
}

func (e governanceEntry) matches(filter governanceFilter) bool {
	if !e.affected() {
		return false
	}
	if len(filter.issueTypes) > 0 {
		matched := false
		for marker := range filter.issueTypes {
			if e.hasMarker(marker) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if filter.spaceID != "" && e.row.space != filter.spaceID {
		return false
	}
	if filter.ownerSet {
		if filter.ownerUnassigned {
			if e.row.owner != nil {
				return false
			}
		} else if e.row.owner == nil || *e.row.owner != filter.ownerID {
			return false
		}
	}
	if filter.editorialState != "" {
		matched := false
		for _, variant := range e.variants {
			if string(variant.EditorialState) == filter.editorialState {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func governanceSeverity(entry governanceEntry) int {
	switch {
	case entry.expired:
		return 4
	case entry.broken > 0:
		return 3
	case entry.needsReview:
		return 2
	case entry.unassigned:
		return 1
	}
	return 0
}

func governanceUrgencyDate(entry governanceEntry) string {
	if entry.expired && entry.row.expirationDate != nil {
		return entry.row.expirationDate.Format(time.DateOnly)
	}
	if entry.needsReview && entry.row.reviewDate != nil {
		return entry.row.reviewDate.Format(time.DateOnly)
	}
	return ""
}

func compareGovernanceDate(left, right *time.Time) int {
	switch {
	case left == nil && right == nil:
		return 0
	case left == nil:
		return 1
	case right == nil:
		return -1
	case left.Before(*right):
		return -1
	case left.After(*right):
		return 1
	}
	return 0
}

func sortGovernance(entries []governanceEntry, order coreapi.GovernanceSort) {
	sort.Slice(entries, func(i, j int) bool {
		left, right := entries[i], entries[j]
		switch order {
		case coreapi.ReviewDate:
			if compared := compareGovernanceDate(left.row.reviewDate, right.row.reviewDate); compared != 0 {
				return compared < 0
			}
		case coreapi.ExpirationDate:
			if compared := compareGovernanceDate(left.row.expirationDate, right.row.expirationDate); compared != 0 {
				return compared < 0
			}
		default:
			leftSeverity, rightSeverity := governanceSeverity(left), governanceSeverity(right)
			if leftSeverity != rightSeverity {
				return leftSeverity > rightSeverity
			}
			leftDate, rightDate := governanceUrgencyDate(left), governanceUrgencyDate(right)
			if leftDate != rightDate {
				if leftDate == "" {
					return false
				}
				if rightDate == "" {
					return true
				}
				return leftDate < rightDate
			}
		}
		return left.row.id < right.row.id
	})
}

// governanceVariants loads the visible Locale summaries in one query so a page
// does not issue one variant read per Document.
func (s *projectSession) governanceVariants(ids []string) (map[string][]coreapi.VariantSummary, error) {
	result := map[string][]coreapi.VariantSummary{}
	if len(ids) == 0 {
		return result, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT v.document_id,v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.title,w.audience,w.applicable_product_version_ids
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=ANY($1::text[])
 ORDER BY v.document_id COLLATE "C",v.locale COLLATE "C"`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var document string
		var variant coreapi.VariantSummary
		var approved, review *int
		var audience coreapi.Audience
		var versions []byte
		if err = rows.Scan(&document, &variant.Locale, &variant.EditorialState, &approved, &review, &variant.Title, &audience, &versions); err != nil {
			return nil, err
		}
		variant.Audience = &audience
		var applicable coreapi.ProductVersionIds
		if err = json.Unmarshal(versions, &applicable); err != nil {
			return nil, err
		}
		variant.ApplicableProductVersionIds = &applicable
		variant.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if approved != nil {
			variant.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
		}
		variant.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if review != nil {
			variant.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
		}
		result[document] = append(result[document], variant)
	}
	return result, rows.Err()
}

// governanceHealth aggregates the P8-T002 current-content contexts for every
// visible Document. WorkingCopy bodies and current review/approved Revision
// bodies are read in two batched queries; target resolution still follows the
// shared resolver and its masked target_unavailable semantics.
func (s *projectSession) governanceHealth(entries map[string]*governanceEntry, ids []string, project string) error {
	if len(ids) == 0 {
		return nil
	}
	contexts := map[string][]healthContextSource{}
	rows, err := s.tx.Query(s.ctx, `SELECT w.document_id,w.locale,w.body,v.review_revision,v.approved_revision
 FROM document_working_copies w JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale
 WHERE w.document_id=ANY($1::text[])
 ORDER BY w.document_id COLLATE "C",w.locale COLLATE "C"`, ids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var document, locale string
		var raw []byte
		var review, approved *int
		if err = rows.Scan(&document, &locale, &raw, &review, &approved); err != nil {
			rows.Close()
			return err
		}
		var body any
		if err = json.Unmarshal(raw, &body); err != nil {
			rows.Close()
			return err
		}
		contexts[document] = append(contexts[document], healthContextSource{
			kind: coreapi.HealthContextKindWorkingCopy, locale: locale, body: body,
		})
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	revisions, err := s.tx.Query(s.ctx, `SELECT r.document_id,r.locale,r.revision_no,r.body
 FROM document_revisions r JOIN document_variants v ON v.document_id=r.document_id AND v.locale=r.locale
 WHERE r.document_id=ANY($1::text[]) AND (r.revision_no=v.review_revision OR r.revision_no=v.approved_revision)
 ORDER BY r.document_id COLLATE "C",r.locale COLLATE "C",r.revision_no`, ids)
	if err != nil {
		return err
	}
	for revisions.Next() {
		var document, locale string
		var number int
		var raw []byte
		if err = revisions.Scan(&document, &locale, &number, &raw); err != nil {
			revisions.Close()
			return err
		}
		var body any
		if err = json.Unmarshal(raw, &body); err != nil {
			revisions.Close()
			return err
		}
		revision := number
		contexts[document] = append(contexts[document], healthContextSource{
			kind: coreapi.HealthContextKindRevision, locale: locale, revision: &revision, body: body,
		})
	}
	err = revisions.Err()
	revisions.Close()
	if err != nil {
		return err
	}
	resolver := newHealthResolver(s, project)
	for document, sources := range contexts {
		sort.SliceStable(sources, func(i, j int) bool {
			left, right := sources[i], sources[j]
			if left.kind != right.kind {
				return left.kind == coreapi.HealthContextKindWorkingCopy
			}
			if left.locale != right.locale {
				return left.locale < right.locale
			}
			leftRevision, rightRevision := 0, 0
			if left.revision != nil {
				leftRevision = *left.revision
			}
			if right.revision != nil {
				rightRevision = *right.revision
			}
			return leftRevision < rightRevision
		})
		for _, source := range sources {
			_, summary, _, healthErr := resolver.checkContext(document, source.body, source.locale, source.title)
			if healthErr != nil {
				return healthErr
			}
			entries[document].broken += summary.Broken
			entries[document].unverified += summary.Unverified
		}
	}
	return nil
}

// projectGovernance is the P8-T003 read-only dashboard. Visibility follows the
// same ADR-010 document role chain as listProjectDocuments; hidden Documents
// and Spaces never contribute to items, summary or total.
func (s *projectSession) projectGovernance(project string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	filter, reject, err := governanceFilterFromQuery(q)
	if reject != nil || err != nil {
		return reject, err
	}
	if filter.spaceID != "" {
		if _, reject, err = s.loadSpace(filter.spaceID, project, false); reject != nil || err != nil {
			return reject, err
		}
	}
	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}
	today := time.Now().UTC()
	// A continuation reads only the short-lived snapshot; it does not re-derive
	// health or re-evaluate filters, so later content drift cannot reshuffle an
	// already-consumed page.
	if raw, present := q["cursor"]; present {
		return s.governanceSnapshotPage(project, raw[0], filter, generation, today)
	}

	todayText := today.Format(time.DateOnly)
	rows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.project_id=$1 AND ($3='' OR d.space_id=$3) ORDER BY d.id COLLATE "C" FOR SHARE OF d,s`, project, s.principal, filter.spaceID)
	if err != nil {
		return nil, err
	}
	entries := map[string]*governanceEntry{}
	order := []string{}
	for rows.Next() {
		row, scanErr := scanDocument(rows)
		if scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		if row.role() == "" {
			continue
		}
		entry := &governanceEntry{row: row}
		reviewText, expirationText := dateText(row.reviewDate), dateText(row.expirationDate)
		entry.needsReview = reviewText != "" && todayText >= reviewText
		entry.expired = expirationText != "" && todayText > expirationText
		entry.unassigned = row.owner == nil
		entries[row.id] = entry
		order = append(order, row.id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	variants, err := s.governanceVariants(order)
	if err != nil {
		return nil, err
	}
	for id, entry := range entries {
		entry.variants = variants[id]
		if len(entry.variants) == 0 {
			return nil, errors.New("governance: visible document has no locale variant")
		}
	}
	if err = s.governanceHealth(entries, order, project); err != nil {
		return nil, err
	}

	summary := coreapi.GovernanceSummary{Documents: len(entries)}
	all := make([]governanceEntry, 0, len(entries))
	for _, id := range order {
		entry := *entries[id]
		all = append(all, entry)
		summary.BrokenReferences += entry.broken
		summary.UnverifiedReferences += entry.unverified
		if entry.affected() {
			summary.AffectedDocuments++
		}
		if entry.needsReview {
			summary.NeedsReview++
		}
		if entry.expired {
			summary.Expired++
		}
		if entry.broken > 0 {
			summary.Broken++
		}
		if entry.unassigned {
			summary.UnassignedOwner++
		}
	}
	summary.Issues = summary.NeedsReview + summary.Expired + summary.Broken + summary.UnassignedOwner

	matched := make([]governanceEntry, 0, len(all))
	for _, entry := range all {
		if entry.matches(filter) {
			matched = append(matched, entry)
		}
	}
	sortGovernance(matched, filter.sort)
	items := make([]coreapi.GovernanceDocument, 0, len(matched))
	for _, entry := range matched {
		items = append(items, governanceDocumentOf(entry))
	}
	result := coreapi.ProjectGovernance{
		ProjectId: coreapi.Id(project), EvaluatedOn: coreapi.BusinessDate{Time: today},
		Summary: summary, Total: len(items), Items: items[:min(filter.limit, len(items))],
		NextCursor: nullable.NewNullNullable[coreapi.CursorToken](),
	}
	if end := min(filter.limit, len(items)); end < len(items) {
		handle, insertErr := s.storeGovernanceSnapshot(project, filter, generation, items, summary, end, today)
		if insertErr != nil {
			return nil, insertErr
		}
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(handle))
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM project_governance_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

// storeGovernanceSnapshot persists one opaque continuation handle. Items,
// summary and total are frozen for the cursor lifetime; only the cursor is
// advanced. The same principal/scope/limit/permission binding is rechecked on
// every later page.
func (s *projectSession) storeGovernanceSnapshot(project string, filter governanceFilter, generation int64, items []coreapi.GovernanceDocument, summary coreapi.GovernanceSummary, offset int, evaluatedOn time.Time) (string, error) {
	handle := randomSecretToken()
	payload, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	summaryPayload, err := json.Marshal(summary)
	if err != nil {
		return "", err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO project_governance_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,summary,evaluated_on,total,page_offset,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()+interval '15 minutes')`,
		handle, s.principal, project, filter.scope(), filter.limit, generation, payload, summaryPayload, evaluatedOn.Format(time.DateOnly), len(items), offset); err != nil {
		return "", err
	}
	return handle, nil
}

// governanceSnapshotPage answers a continuation without re-deriving health.
func (s *projectSession) governanceSnapshotPage(project, cursor string, filter governanceFilter, generation int64, today time.Time) (*projectResponse, error) {
	var savedPrincipal, savedProject, savedScope string
	var savedLimit int
	var savedGeneration int64
	var savedItems, savedSummary []byte
	var savedEvaluatedOn time.Time
	var savedTotal, offset int
	err := s.tx.QueryRow(s.ctx, `SELECT principal_id,project_id,scope,page_limit,permission_generation,items,summary,evaluated_on,total,page_offset
 FROM project_governance_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursor).
		Scan(&savedPrincipal, &savedProject, &savedScope, &savedLimit, &savedGeneration, &savedItems, &savedSummary, &savedEvaluatedOn, &savedTotal, &offset)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("INVALID_CURSOR"), nil
	}
	if err != nil {
		return nil, err
	}
	if savedPrincipal != s.principal || savedProject != project || savedScope != filter.scope() || savedLimit != filter.limit || savedGeneration != generation {
		return problem("INVALID_CURSOR"), nil
	}
	items := []coreapi.GovernanceDocument{}
	if err = json.Unmarshal(savedItems, &items); err != nil {
		return nil, err
	}
	summary := coreapi.GovernanceSummary{}
	if err = json.Unmarshal(savedSummary, &summary); err != nil {
		return nil, err
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	end := min(offset+filter.limit, len(items))
	result := coreapi.ProjectGovernance{
		ProjectId: coreapi.Id(project), EvaluatedOn: coreapi.BusinessDate{Time: savedEvaluatedOn},
		Summary: summary, Total: savedTotal, Items: items[offset:end],
		NextCursor: nullable.NewNullNullable[coreapi.CursorToken](),
	}
	if end < len(items) {
		handle := randomSecretToken()
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO project_governance_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,summary,evaluated_on,total,page_offset,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()+interval '15 minutes')`,
			handle, s.principal, project, savedScope, savedLimit, savedGeneration, savedItems, savedSummary, savedEvaluatedOn.Format(time.DateOnly), savedTotal, end); err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(handle))
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM project_governance_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}
