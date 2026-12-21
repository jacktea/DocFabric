package core

// P8-T037 (ADR-080 D2): two-level immutable audit ledger query and
// synchronous streaming CSV/JSON export. Organization queries merge the
// organization ledger with every Project ledger in the Organization; Project
// queries read only that Project's core_change_audit JOIN the immutable
// Outbox envelope's safe metadata. No body, comment body, secret, Webhook URL,
// recipient or token ever enters these responses.

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	auditExportHardLimit = 10000
	auditDefaultPageSize = 50
)

type auditLogFilter struct {
	scope      string
	projectID  string
	actorID    string
	operation  string
	targetKind string
	targetID   string
	mutationID string
	from       *time.Time
	to         *time.Time
}

type auditLogRecord struct {
	id             string
	scope          string
	organizationID string
	projectID      *string
	actorID        string
	actorDisplay   *string
	operation      string
	targetKind     *string
	targetID       *string
	mutationID     string
	occurredAt     time.Time
	change         *string
	versions       map[string]any
	hasVersions    bool
}

func auditPageLimit(q url.Values) (int, *projectResponse) {
	limit := auditDefaultPageSize
	if raw, ok := q["limit"]; ok {
		value, err := strconv.Atoi(raw[0])
		if err != nil || value < 1 || value > 100 {
			return 0, problem("MALFORMED_REQUEST")
		}
		limit = value
	}
	return limit, nil
}

func parseAuditLogFilter(q url.Values, organizationScope bool) (auditLogFilter, *projectResponse) {
	var f auditLogFilter
	if organizationScope {
		f.scope = "all"
		if raw, ok := q["scope"]; ok {
			f.scope = raw[0]
			if f.scope != "all" && f.scope != "organization" && f.scope != "project" {
				return f, problem("MALFORMED_REQUEST")
			}
		}
		if raw, ok := q["projectId"]; ok {
			if !idPattern.MatchString(raw[0]) {
				return f, problem("MALFORMED_REQUEST")
			}
			f.projectID = raw[0]
		}
	} else {
		f.scope = "project"
	}
	if raw, ok := q["actorId"]; ok {
		if !idPattern.MatchString(raw[0]) {
			return f, problem("MALFORMED_REQUEST")
		}
		f.actorID = raw[0]
	}
	if raw, ok := q["operation"]; ok {
		if n := utf8.RuneCountInString(raw[0]); n < 1 || n > 64 {
			return f, problem("MALFORMED_REQUEST")
		}
		f.operation = raw[0]
	}
	if raw, ok := q["targetKind"]; ok {
		if n := utf8.RuneCountInString(raw[0]); n < 1 || n > 64 {
			return f, problem("MALFORMED_REQUEST")
		}
		f.targetKind = raw[0]
	}
	if raw, ok := q["targetId"]; ok {
		if !idPattern.MatchString(raw[0]) {
			return f, problem("MALFORMED_REQUEST")
		}
		f.targetID = raw[0]
	}
	if raw, ok := q["mutationId"]; ok {
		if n := utf8.RuneCountInString(raw[0]); n < 1 || n > 128 {
			return f, problem("MALFORMED_REQUEST")
		}
		f.mutationID = raw[0]
	}
	if raw, ok := q["from"]; ok {
		parsed, err := time.Parse(time.RFC3339Nano, raw[0])
		if err != nil {
			return f, problem("MALFORMED_REQUEST")
		}
		f.from = &parsed
	}
	if raw, ok := q["to"]; ok {
		parsed, err := time.Parse(time.RFC3339Nano, raw[0])
		if err != nil {
			return f, problem("MALFORMED_REQUEST")
		}
		f.to = &parsed
	}
	return f, nil
}

func auditTimeKey(value *time.Time) string {
	if value == nil {
		return ""
	}
	return value.UTC().Format(time.RFC3339Nano)
}

func auditFilterDigest(operation, scopeID string, f auditLogFilter) string {
	return keysetFilterDigest(operation, scopeID, f.scope, f.projectID, f.actorID,
		f.operation, f.targetKind, f.targetID, f.mutationID,
		auditTimeKey(f.from), auditTimeKey(f.to))
}

// buildAuditLogUnion builds the merge query over the selected immutable
// ledgers. Filters are applied to the unified column names inside each branch
// so the covering indexes remain usable.
func buildAuditLogUnion(orgID string, organizationScope bool, f auditLogFilter) (string, []any, error) {
	args := []any{orgID}
	where := []string{}
	add := func(expr string, value any) {
		args = append(args, value)
		where = append(where, fmt.Sprintf(expr, len(args)))
	}
	if f.projectID != "" {
		add("project_id = $%d", f.projectID)
	}
	if f.actorID != "" {
		add("actor_id = $%d", f.actorID)
	}
	if f.operation != "" {
		add("operation = $%d", f.operation)
	}
	if f.targetKind != "" {
		add("target_kind = $%d", f.targetKind)
	}
	if f.targetID != "" {
		add("target_id = $%d", f.targetID)
	}
	if f.mutationID != "" {
		add("mutation_id = $%d", f.mutationID)
	}
	if f.from != nil {
		add("occurred_at >= $%d", *f.from)
	}
	if f.to != nil {
		add("occurred_at < $%d", *f.to)
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}
	wrap := func(base string) string {
		return "SELECT * FROM (" + base + ") AS ledger" + whereSQL
	}

	orgBase := `SELECT a.event_id::text AS id, 'organization'::text AS scope,
  a.organization_id::text AS organization_id, NULL::text AS project_id,
  a.actor_id::text AS actor_id, NULLIF(btrim(u.display_name),'') AS display_name,
  a.operation, NULL::text AS target_kind, NULL::text AS target_id,
  a.mutation_id, a.occurred_at, NULLIF(o.payload->>'change','') AS change,
  CASE WHEN o.payload ? 'metadataVersion' AND o.payload->'metadataVersion' IS NOT NULL
    THEN jsonb_build_object('metadataVersion', o.payload->'metadataVersion') ELSE NULL::jsonb END AS versions
FROM organization_change_audit a
JOIN organization_change_outbox o ON o.id = a.event_id
LEFT JOIN users u ON u.id = a.actor_id
WHERE a.organization_id = $1`

	projectBase := `SELECT a.event_id::text AS id, 'project'::text AS scope,
  p.organization_id::text AS organization_id, a.project_id::text AS project_id,
  a.actor_id::text AS actor_id, NULLIF(btrim(u.display_name),'') AS display_name,
  a.operation, NULLIF(e.payload->'target'->>'kind','') AS target_kind,
  NULLIF(e.payload->'target'->>'id','') AS target_id,
  a.mutation_id, a.occurred_at, NULLIF(e.payload->>'change','') AS change,
  (e.payload->'versions') AS versions
FROM core_change_audit a
JOIN projects p ON p.id = a.project_id
JOIN outbox_events e ON e.id = a.event_id
LEFT JOIN users u ON u.id = a.actor_id
WHERE p.organization_id = $1`

	includeOrg, includeProject := true, true
	if organizationScope {
		includeOrg = f.scope != "project"
		includeProject = f.scope != "organization"
	} else {
		includeOrg = false
	}
	parts := make([]string, 0, 2)
	if includeOrg {
		parts = append(parts, wrap(orgBase))
	}
	if includeProject {
		parts = append(parts, wrap(projectBase))
	}
	if len(parts) == 0 {
		return "", nil, fmt.Errorf("audit scope selected no ledger")
	}
	return strings.Join(parts, " UNION ALL "), args, nil
}

func nullableAuditID(value *string) nullable.Nullable[coreapi.Id] {
	if value == nil || *value == "" || !idPattern.MatchString(*value) {
		return nullable.NewNullNullable[coreapi.Id]()
	}
	return nullable.NewNullableWithValue[coreapi.Id](coreapi.Id(*value))
}

func nullableAuditString(value *string) nullable.Nullable[string] {
	if value == nil || *value == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(*value)
}

func nullableAuditChange(value *string) nullable.Nullable[coreapi.AuditLogEntryChange] {
	if value == nil {
		return nullable.NewNullNullable[coreapi.AuditLogEntryChange]()
	}
	switch *value {
	case "created", "updated", "deleted":
		return nullable.NewNullableWithValue(coreapi.AuditLogEntryChange(*value))
	default:
		return nullable.NewNullNullable[coreapi.AuditLogEntryChange]()
	}
}

var auditVersionKeys = map[string]bool{
	"metadataVersion": true, "workingCopyVersion": true, "sourceWorkingCopyVersion": true,
	"editorialVersion": true, "revision": true, "approvedRevision": true,
	"reviewRevision": true, "assetVersion": true, "sequence": true,
}

// sanitizeAuditVersions keeps only the closed safe version metadata fields of
// the immutable envelope; arbitrary payload members can never leak through
// the versions column of an audit query or export.
func sanitizeAuditVersions(versions map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range versions {
		if !auditVersionKeys[key] {
			continue
		}
		switch v := value.(type) {
		case nil, bool, float64:
			out[key] = v
		case string:
			if utf8.RuneCountInString(v) <= 256 && !strings.ContainsAny(v, "\r\n\x00") {
				out[key] = v
			}
		}
	}
	return out
}

func nullableAuditVersions(versions map[string]any, present bool) nullable.Nullable[map[string]interface{}] {
	if !present {
		return nullable.NewNullNullable[map[string]interface{}]()
	}
	if versions == nil {
		versions = map[string]any{}
	}
	return nullable.NewNullableWithValue[map[string]interface{}](sanitizeAuditVersions(versions))
}

func (r auditLogRecord) view() coreapi.AuditLogEntry {
	return coreapi.AuditLogEntry{
		Id:               coreapi.Id(r.id),
		Scope:            coreapi.AuditLogEntryScope(r.scope),
		OrganizationId:   coreapi.Id(r.organizationID),
		ProjectId:        nullableAuditID(r.projectID),
		ActorId:          coreapi.Id(r.actorID),
		ActorDisplayName: nullableAuditString(r.actorDisplay),
		Operation:        r.operation,
		TargetKind:       nullableAuditString(r.targetKind),
		TargetId:         nullableAuditID(r.targetID),
		MutationId:       r.mutationID,
		OccurredAt:       r.occurredAt.UTC(),
		Change:           nullableAuditChange(r.change),
		Versions:         nullableAuditVersions(r.versions, r.hasVersions),
	}
}

func scanAuditLogRecord(row pgx.Row) (auditLogRecord, error) {
	var r auditLogRecord
	var versionsRaw string
	err := row.Scan(&r.id, &r.scope, &r.organizationID, &r.projectID, &r.actorID,
		&r.actorDisplay, &r.operation, &r.targetKind, &r.targetID, &r.mutationID,
		&r.occurredAt, &r.change, &versionsRaw)
	if err != nil {
		return r, err
	}
	if versionsRaw != "" && versionsRaw != "null" {
		if err := json.Unmarshal([]byte(versionsRaw), &r.versions); err != nil {
			return r, err
		}
		r.hasVersions = true
	}
	return r, nil
}

const auditSelectColumns = `x.id, x.scope, x.organization_id, x.project_id, x.actor_id,
  x.display_name, x.operation, x.target_kind, x.target_id, x.mutation_id,
  x.occurred_at, x.change, COALESCE(x.versions, 'null'::jsonb)::text`

func (s *projectSession) queryAuditLogPage(unionSQL string, filterArgs []any, cursorTS *time.Time, cursorID string, limit int) ([]auditLogRecord, error) {
	args := append([]any{}, filterArgs...)
	cursorClause := ""
	if cursorTS != nil {
		args = append(args, *cursorTS, cursorID)
		cursorClause = fmt.Sprintf(` WHERE (x.occurred_at, x.id COLLATE "C") < ($%d::timestamptz, $%d COLLATE "C")`,
			len(args)-1, len(args))
	}
	args = append(args, limit)
	query := `SELECT ` + auditSelectColumns + ` FROM (` + unionSQL + `) AS x` + cursorClause +
		` ORDER BY x.occurred_at DESC, x.id COLLATE "C" DESC LIMIT $` + strconv.Itoa(len(args))
	rows, err := s.tx.Query(s.ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := make([]auditLogRecord, 0, limit)
	for rows.Next() {
		record, err := scanAuditLogRecord(rows)
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, rows.Err()
}

func (s *projectSession) listAuditLogsPage(operation, orgID, scopeID string, includeOrg bool, filter auditLogFilter, q url.Values) (*projectResponse, error) {
	limit, reject := auditPageLimit(q)
	if reject != nil {
		return reject, nil
	}
	generation, err := s.permissionGeneration(orgID)
	if err != nil {
		return nil, err
	}
	unionSQL, filterArgs, err := buildAuditLogUnion(orgID, includeOrg, filter)
	if err != nil {
		return nil, err
	}
	var total int
	if err := s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM (`+unionSQL+`) AS x`, filterArgs...).Scan(&total); err != nil {
		return nil, err
	}
	digest := auditFilterDigest(operation, scopeID, filter)
	var cursorTS *time.Time
	cursorID := ""
	if raw, ok := q["cursor"]; ok {
		keys, reject := s.decodeKeysetCursor(raw[0], operation, scopeID, generation, limit, digest, 2)
		if reject != nil {
			return reject, nil
		}
		parsed, parseErr := time.Parse(time.RFC3339Nano, keys[0])
		if parseErr != nil {
			return problem("INVALID_CURSOR"), nil
		}
		cursorTS, cursorID = &parsed, keys[1]
	}
	records, err := s.queryAuditLogPage(unionSQL, filterArgs, cursorTS, cursorID, limit+1)
	if err != nil {
		return nil, err
	}
	hasMore := len(records) > limit
	if hasMore {
		records = records[:limit]
	}
	items := make([]coreapi.AuditLogEntry, 0, len(records))
	for _, record := range records {
		items = append(items, record.view())
	}
	result := coreapi.AuditLogList{Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken](), Total: &total}
	if hasMore && len(records) > 0 {
		last := records[len(records)-1]
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(
			s.encodeKeysetCursor(operation, scopeID, generation, limit, digest,
				last.occurredAt.UTC().Format(time.RFC3339Nano), last.id)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

func (s *projectSession) listOrganizationAuditLogs(orgID string, q url.Values) (*projectResponse, error) {
	orgScope, reject, err := s.notificationOrganization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	filter, reject := parseAuditLogFilter(q, true)
	if reject != nil {
		return reject, nil
	}
	return s.listAuditLogsPage(opListOrganizationAuditLogs, orgScope.organizationID, "organization:"+orgScope.organizationID, true, filter, q)
}

func (s *projectSession) listProjectAuditLogs(projectID string, q url.Values) (*projectResponse, error) {
	scope, reject, err := s.notificationProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	filter, reject := parseAuditLogFilter(q, false)
	if reject != nil {
		return reject, nil
	}
	filter.projectID = scope.projectID
	return s.listAuditLogsPage(opListProjectAuditLogs, scope.organizationID, "project:"+scope.projectID, false, filter, q)
}

func csvFormulaSafe(value string) string {
	if value == "" {
		return value
	}
	switch value[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + value
	}
	return value
}

func auditRecordString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func renderAuditLogCSV(records []auditLogRecord) ([]byte, error) {
	var buf bytes.Buffer
	writer := csv.NewWriter(&buf)
	header := []string{"id", "scope", "organizationId", "projectId", "actorId", "actorDisplayName",
		"operation", "targetKind", "targetId", "mutationId", "occurredAt", "change", "versions"}
	if err := writer.Write(header); err != nil {
		return nil, err
	}
	for _, record := range records {
		versions := ""
		if record.hasVersions {
			encoded, err := json.Marshal(sanitizeAuditVersions(record.versions))
			if err != nil {
				return nil, err
			}
			versions = string(encoded)
		}
		row := []string{
			record.id, record.scope, record.organizationID, auditRecordString(record.projectID),
			record.actorID, auditRecordString(record.actorDisplay), record.operation,
			auditRecordString(record.targetKind), auditRecordString(record.targetID),
			record.mutationID, record.occurredAt.UTC().Format(time.RFC3339Nano),
			auditRecordString(record.change), versions,
		}
		for i := range row {
			row[i] = csvFormulaSafe(row[i])
		}
		if err := writer.Write(row); err != nil {
			return nil, err
		}
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (s *projectSession) exportAuditRows(unionSQL string, filterArgs []any) ([]auditLogRecord, *projectResponse, error) {
	args := append([]any{}, filterArgs...)
	args = append(args, auditExportHardLimit+1)
	query := `SELECT ` + auditSelectColumns + ` FROM (` + unionSQL + `) AS x
 ORDER BY x.occurred_at DESC, x.id COLLATE "C" DESC LIMIT $` + strconv.Itoa(len(args))
	rows, err := s.tx.Query(s.ctx, query, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	records := make([]auditLogRecord, 0, 64)
	for rows.Next() {
		record, err := scanAuditLogRecord(rows)
		if err != nil {
			return nil, nil, err
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	if len(records) > auditExportHardLimit {
		return nil, problem("AUDIT_EXPORT_LIMIT_EXCEEDED"), nil
	}
	return records, nil, nil
}

func (s *projectSession) buildAuditExportResponse(scopeName string, format string, records []auditLogRecord) (*projectResponse, error) {
	filename := fmt.Sprintf("docfabric-audit-%s-%s.%s", scopeName, time.Now().UTC().Format("20060102"), format)
	headers := map[string]string{
		"Content-Disposition":    contentDisposition(filename),
		"X-Content-Type-Options": "nosniff",
	}
	if format == "json" {
		items := make([]coreapi.AuditLogEntry, 0, len(records))
		for _, record := range records {
			items = append(items, record.view())
		}
		total := len(items)
		payload, err := json.Marshal(coreapi.AuditLogList{
			Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken](), Total: &total,
		})
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status:       200,
			stream:       io.NopCloser(bytes.NewReader(payload)),
			streamLength: int64(len(payload)),
			contentType:  "application/json; charset=utf-8",
			headers:      headers,
		}, nil
	}
	data, err := renderAuditLogCSV(records)
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status:       200,
		stream:       io.NopCloser(bytes.NewReader(data)),
		streamLength: int64(len(data)),
		contentType:  "text/csv; charset=utf-8",
		headers:      headers,
	}, nil
}

func validationFormat(q url.Values) (string, *projectResponse) {
	format := q.Get("format")
	if format != "csv" && format != "json" {
		return "", problem("MALFORMED_REQUEST")
	}
	return format, nil
}

func (s *projectSession) exportOrganizationAuditLogs(orgID string, q url.Values) (*projectResponse, error) {
	orgScope, reject, err := s.notificationOrganization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	filter, reject := parseAuditLogFilter(q, true)
	if reject != nil {
		return reject, nil
	}
	format, reject := validationFormat(q)
	if reject != nil {
		return reject, nil
	}
	unionSQL, filterArgs, err := buildAuditLogUnion(orgScope.organizationID, true, filter)
	if err != nil {
		return nil, err
	}
	records, reject, err := s.exportAuditRows(unionSQL, filterArgs)
	if reject != nil || err != nil {
		return reject, err
	}
	if err := s.writeOrganizationOpsAudit(orgScope.organizationID, "audit-log-export"); err != nil {
		return nil, err
	}
	return s.buildAuditExportResponse("organization", format, records)
}

func (s *projectSession) exportProjectAuditLogs(projectID string, q url.Values) (*projectResponse, error) {
	scope, reject, err := s.notificationProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	filter, reject := parseAuditLogFilter(q, false)
	if reject != nil {
		return reject, nil
	}
	filter.projectID = scope.projectID
	format, reject := validationFormat(q)
	if reject != nil {
		return reject, nil
	}
	unionSQL, filterArgs, err := buildAuditLogUnion(scope.organizationID, false, filter)
	if err != nil {
		return nil, err
	}
	records, reject, err := s.exportAuditRows(unionSQL, filterArgs)
	if reject != nil || err != nil {
		return reject, err
	}
	version, err := s.projectMetadataVersion(scope.projectID)
	if err != nil {
		return nil, err
	}
	target := map[string]any{"kind": "project", "id": scope.projectID}
	versions := map[string]any{"metadataVersion": version}
	if err := s.writeProjectOpsAudit(scope.projectID, "audit-log-export", "created", scope.projectID, target, versions); err != nil {
		return nil, err
	}
	return s.buildAuditExportResponse("project", format, records)
}

func (a *API) ListOrganizationAuditLogs(ctx context.Context, r coreapi.ListOrganizationAuditLogsRequestObject) (coreapi.ListOrganizationAuditLogsResponseObject, error) {
	return a.projectOperation(ctx, opListOrganizationAuditLogs, r.OrganizationId, nil)
}

func (a *API) ExportOrganizationAuditLogs(ctx context.Context, r coreapi.ExportOrganizationAuditLogsRequestObject) (coreapi.ExportOrganizationAuditLogsResponseObject, error) {
	return a.projectOperation(ctx, opExportOrganizationAuditLogs, r.OrganizationId, nil)
}

func (a *API) ListProjectAuditLogs(ctx context.Context, r coreapi.ListProjectAuditLogsRequestObject) (coreapi.ListProjectAuditLogsResponseObject, error) {
	return a.projectOperation(ctx, opListProjectAuditLogs, r.ProjectId, nil)
}

func (a *API) ExportProjectAuditLogs(ctx context.Context, r coreapi.ExportProjectAuditLogsRequestObject) (coreapi.ExportProjectAuditLogsResponseObject, error) {
	return a.projectOperation(ctx, opExportProjectAuditLogs, r.ProjectId, nil)
}

func (p *projectResponse) VisitListOrganizationAuditLogsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitExportOrganizationAuditLogsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectAuditLogsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitExportProjectAuditLogsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
