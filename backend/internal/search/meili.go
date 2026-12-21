package search

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// MeiliConfig addresses the search engine. Endpoint and API key come from
// the environment like every other infrastructure dependency; the key is a
// server-only credential (ADR-030: browsers never reach the index).
type MeiliConfig struct {
	Endpoint string
	APIKey   string
	Timeout  time.Duration
}

// DefaultMeiliTimeout bounds one HTTP round trip to the local engine.
const DefaultMeiliTimeout = 10 * time.Second

const (
	meiliTaskPoll       = 25 * time.Millisecond
	meiliTaskDeadline   = 30 * time.Second
	meiliDocumentClause = 1000
)

// Meili is a minimal client for the admin index operations this projection
// needs: ensure the index and its filterable attributes, add documents and
// await the task, delete single documents or a document's whole key family.
// Task completion is awaited because an acknowledged event must mean the
// index change is durable, not merely queued.
type Meili struct {
	endpoint            *url.URL
	apiKey              string
	http                *http.Client
	ensureMu            sync.Mutex
	ensuredIndexes      map[string]bool
	chunkEnsureMu       sync.Mutex
	ensuredChunkIndexes map[string]bool
}

// NewMeili validates the endpoint without contacting the engine; failures
// surface on first use and retry through the Outbox schedule.
func NewMeili(config MeiliConfig) (*Meili, error) {
	endpoint, err := url.Parse(strings.TrimRight(config.Endpoint, "/"))
	if err != nil || endpoint.Scheme == "" || endpoint.Host == "" {
		return nil, fmt.Errorf("meilisearch endpoint %q is not an absolute URL", config.Endpoint)
	}
	timeout := config.Timeout
	if timeout <= 0 {
		timeout = DefaultMeiliTimeout
	}
	return &Meili{endpoint: endpoint, apiKey: config.APIKey, http: &http.Client{Timeout: timeout}}, nil
}

// MeiliError is a non-2xx answer. It carries the engine's code only; request
// bodies and credentials never enter the message.
type MeiliError struct {
	Op     string
	Status int
	Code   string
}

func (e *MeiliError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("meilisearch %s: HTTP %d %s", e.Op, e.Status, e.Code)
	}
	return fmt.Sprintf("meilisearch %s: HTTP %d", e.Op, e.Status)
}

func (m *Meili) request(ctx context.Context, op, method, path string, query url.Values, body any, decoded any) error {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("meilisearch %s: encode request: %w", op, err)
		}
		reader = bytes.NewReader(encoded)
	}
	target := *m.endpoint
	target.Path = strings.TrimRight(target.Path, "/") + path
	if query != nil {
		target.RawQuery = query.Encode()
	}
	request, err := http.NewRequestWithContext(ctx, method, target.String(), reader)
	if err != nil {
		return fmt.Errorf("meilisearch %s: build request: %w", op, err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if m.apiKey != "" {
		request.Header.Set("Authorization", "Bearer "+m.apiKey)
	}
	response, err := m.http.Do(request)
	if err != nil {
		return fmt.Errorf("meilisearch %s: %w", op, err)
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(response.Body, 16<<20))
	if err != nil {
		return fmt.Errorf("meilisearch %s: read response: %w", op, err)
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		code := ""
		var failure struct {
			Code string `json:"code"`
		}
		if json.Unmarshal(payload, &failure) == nil {
			code = failure.Code
		}
		return &MeiliError{Op: op, Status: response.StatusCode, Code: code}
	}
	if decoded == nil {
		return nil
	}
	if err := json.Unmarshal(payload, decoded); err != nil {
		return fmt.Errorf("meilisearch %s: decode response: %w", op, err)
	}
	return nil
}

type meiliTask struct {
	TaskUID int64 `json:"taskUid"`
	UID     int64 `json:"uid"`
}

func (m *Meili) awaitTask(ctx context.Context, task meiliTask) error {
	uid := task.TaskUID
	if uid == 0 {
		uid = task.UID
	}
	if uid == 0 {
		return fmt.Errorf("meilisearch task response carried no task uid")
	}
	deadline := time.Now().Add(meiliTaskDeadline)
	for {
		var status struct {
			Status string `json:"status"`
			Error  *struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := m.request(ctx, "await task", http.MethodGet, fmt.Sprintf("/tasks/%d", uid), nil, nil, &status); err != nil {
			return err
		}
		switch status.Status {
		case "succeeded":
			return nil
		case "failed", "canceled":
			code := ""
			if status.Error != nil {
				code = status.Error.Code
			}
			return fmt.Errorf("meilisearch task %d %s: %s", uid, status.Status, code)
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("meilisearch task %d did not finish within %s", uid, meiliTaskDeadline)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(meiliTaskPoll):
		}
	}
}

// EnsureAdminIndex creates the admin index with its primary key when missing
// and pins the filterable attributes. Re-running is a no-op, so worker starts
// and rebuilds share one idempotent setup path; both settings and documents
// tasks are awaited, not merely queued.
func (m *Meili) EnsureAdminIndex(ctx context.Context) error {
	return m.ensureIndex(ctx, AdminIndexUID, "indexId", AdminFilterableAttributes, AdminSearchableAttributes)
}

// EnsureReaderIndex creates the reader index with its own identity and primary
// key. The two indexes never share settings, documents or a setup path beyond
// this primitive; re-running is idempotent.
func (m *Meili) EnsureReaderIndex(ctx context.Context) error {
	return m.ensureIndex(ctx, ReaderIndexUID, "indexId", ReaderFilterableAttributes, ReaderSearchableAttributes)
}

func (m *Meili) ensureIndex(ctx context.Context, uid, primaryKey string, filterable, searchable []string) error {
	m.ensureMu.Lock()
	defer m.ensureMu.Unlock()
	if m.ensuredIndexes != nil && m.ensuredIndexes[uid] {
		return nil
	}
	var created struct {
		UID string `json:"uid"`
	}
	err := m.request(ctx, "create index", http.MethodPost, "/indexes", nil, map[string]any{
		"uid":        uid,
		"primaryKey": primaryKey,
	}, &created)
	if err != nil {
		var api *MeiliError
		if !errors.As(err, &api) || api.Code != "index_already_exists" {
			return err
		}
	}
	var settingsTask meiliTask
	if err := m.request(ctx, "filterable attributes", http.MethodPut, "/indexes/"+uid+"/settings/filterable-attributes", nil, filterable, &settingsTask); err != nil {
		return err
	}
	if err := m.awaitTask(ctx, settingsTask); err != nil {
		return err
	}
	var searchableTask meiliTask
	if err := m.request(ctx, "searchable attributes", http.MethodPut, "/indexes/"+uid+"/settings/searchable-attributes", nil, searchable, &searchableTask); err != nil {
		return err
	}
	if err := m.awaitTask(ctx, searchableTask); err != nil {
		return err
	}
	if m.ensuredIndexes == nil {
		m.ensuredIndexes = make(map[string]bool)
	}
	m.ensuredIndexes[uid] = true
	return nil
}

// AddAdminDocuments validates, writes and awaits one batch. Documents are
// validated here so no schema-invalid projection can ever reach the index,
// regardless of the caller.
func (m *Meili) AddAdminDocuments(ctx context.Context, documents []AdminDocument) error {
	if len(documents) == 0 {
		return nil
	}
	for _, document := range documents {
		verdict, issues, err := ValidateAdminDocument(document)
		if err != nil {
			return fmt.Errorf("admin projection %s: encode: %w", document.DocumentKey, err)
		}
		if verdict != VerdictValid {
			return fmt.Errorf("admin projection %s: %s", document.DocumentKey, describeIssues(issues))
		}
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+AdminIndexUID+"/documents", nil, documents, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// AddAdminFaqDocuments validates, writes and awaits one FAQ batch. The FAQ
// shape is its own closed schema; a Document-shaped or unknown field can never
// reach the shared admin index.
func (m *Meili) AddAdminFaqDocuments(ctx context.Context, faqs []AdminFaqDocument) error {
	if len(faqs) == 0 {
		return nil
	}
	for _, faq := range faqs {
		encoded, err := json.Marshal(faq)
		if err != nil {
			return fmt.Errorf("admin FAQ projection %s: encode: %w", faq.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("admin FAQ projection %s: decode: %w", faq.DocumentKey, err)
		}
		verdict, issues := ValidateAdmin(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("admin FAQ projection %s: %s", faq.DocumentKey, describeIssues(issues))
		}
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+AdminIndexUID+"/documents", nil, faqs, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// deleteDocumentsBatch removes up to deleteDocumentsBatchSize primary keys in
// one Meilisearch task per batch, replacing one DELETE request per document.
const (
	deleteDocumentsBatchSize   = 500
	adminUploadBatchSize       = 500
	adminDeleteFilterBatchSize = 100
)

// AddAdminBatch validates and writes a mixed batch of Document, FAQ, and API
// admin projection records to the isolated admin index in bounded batches,
// rejecting any invalid payload before sending HTTP requests.
func (m *Meili) AddAdminBatch(ctx context.Context, documents []AdminDocument, faqs []AdminFaqDocument, apis []AdminAPIDocument) error {
	total := len(documents) + len(faqs) + len(apis)
	if total == 0 {
		return nil
	}
	batch := make([]any, 0, total)
	for _, document := range documents {
		verdict, issues, err := ValidateAdminDocument(document)
		if err != nil {
			return fmt.Errorf("admin projection %s: encode: %w", document.DocumentKey, err)
		}
		if verdict != VerdictValid {
			return fmt.Errorf("admin projection %s: %s", document.DocumentKey, describeIssues(issues))
		}
		batch = append(batch, document)
	}
	for _, faq := range faqs {
		encoded, err := json.Marshal(faq)
		if err != nil {
			return fmt.Errorf("admin FAQ projection %s: encode: %w", faq.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("admin FAQ projection %s: decode: %w", faq.DocumentKey, err)
		}
		verdict, issues := ValidateAdmin(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("admin FAQ projection %s: %s", faq.DocumentKey, describeIssues(issues))
		}
		batch = append(batch, faq)
	}
	for _, api := range apis {
		encoded, err := json.Marshal(api)
		if err != nil {
			return fmt.Errorf("admin API projection %s: encode: %w", api.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("admin API projection %s: decode: %w", api.DocumentKey, err)
		}
		verdict, issues := ValidateAdmin(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("admin API projection %s: %s", api.DocumentKey, describeIssues(issues))
		}
		batch = append(batch, api)
	}
	for start := 0; start < len(batch); start += adminUploadBatchSize {
		end := min(start+adminUploadBatchSize, len(batch))
		var task meiliTask
		if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+AdminIndexUID+"/documents", nil, batch[start:end], &task); err != nil {
			return err
		}
		if err := m.awaitTask(ctx, task); err != nil {
			return err
		}
	}
	return nil
}

func (m *Meili) deleteDocumentsBatch(ctx context.Context, indexUID, operation string, indexIDs []string) error {
	for start := 0; start < len(indexIDs); start += deleteDocumentsBatchSize {
		end := min(start+deleteDocumentsBatchSize, len(indexIDs))
		var task meiliTask
		if err := m.request(ctx, operation, http.MethodPost, "/indexes/"+indexUID+"/documents/delete-batch", nil, indexIDs[start:end], &task); err != nil {
			return ignoreIndexNotFound(err)
		}
		if err := m.awaitTask(ctx, task); err != nil {
			return err
		}
	}
	return nil
}

// DeleteAdminDocument removes one document by its engine primary key
// (indexId — the engine key derived from the logical documentKey) and awaits
// the task.
func (m *Meili) DeleteAdminDocument(ctx context.Context, indexID string) error {
	var task meiliTask
	if err := m.request(ctx, "delete document", http.MethodDelete, "/indexes/"+AdminIndexUID+"/documents/"+url.PathEscape(indexID), nil, nil, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// DeleteAdminDocuments removes many admin primary keys in bounded batches.
func (m *Meili) DeleteAdminDocuments(ctx context.Context, indexIDs []string) error {
	if len(indexIDs) == 0 {
		return nil
	}
	return m.deleteDocumentsBatch(ctx, AdminIndexUID, "delete admin documents", indexIDs)
}

// DeleteAdminDocumentFamily removes every index document of one documentId.
// The current contract has no document deletion operation; this defensive
// path keeps a stale key family from surviving if a truth row disappears
// between resolve and load.
func (m *Meili) DeleteAdminDocumentFamily(ctx context.Context, documentID string) error {
	return m.DeleteAdminDocumentFamilies(ctx, []string{documentID})
}

// DeleteAdminDocumentFamilies removes every index document for the given documentIds.
func (m *Meili) DeleteAdminDocumentFamilies(ctx context.Context, documentIDs []string) error {
	return m.deleteAdminByIDFilter(ctx, "delete document family", "documentId", documentIDs)
}

// DeleteAdminFaqFamily removes every index document of one faqId. The
// contract has no FAQ deletion operation; this defensive path keeps a stale
// FAQ key family from surviving if a truth row disappears.
func (m *Meili) DeleteAdminFaqFamily(ctx context.Context, faqID string) error {
	return m.DeleteAdminFaqFamilies(ctx, []string{faqID})
}

// DeleteAdminFaqFamilies removes every index document for the given faqIds.
func (m *Meili) DeleteAdminFaqFamilies(ctx context.Context, faqIDs []string) error {
	return m.deleteAdminByIDFilter(ctx, "delete FAQ family", "faqId", faqIDs)
}

// AddAdminAPIDocuments validates, writes and awaits one admin API batch. The
// API shape is its own closed schema; Document- or FAQ-shaped fields can never
// reach the shared admin index.
func (m *Meili) AddAdminAPIDocuments(ctx context.Context, apis []AdminAPIDocument) error {
	if len(apis) == 0 {
		return nil
	}
	for _, api := range apis {
		encoded, err := json.Marshal(api)
		if err != nil {
			return fmt.Errorf("admin API projection %s: encode: %w", api.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("admin API projection %s: decode: %w", api.DocumentKey, err)
		}
		verdict, issues := ValidateAdmin(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("admin API projection %s: %s", api.DocumentKey, describeIssues(issues))
		}
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+AdminIndexUID+"/documents", nil, apis, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// DeleteAdminAPIFamily removes every index document of one apiDefinitionId.
// The contract has no definition deletion operation; this defensive path keeps
// a stale API key family from surviving if a truth row disappears.
func (m *Meili) DeleteAdminAPIFamily(ctx context.Context, apiDefinitionID string) error {
	return m.DeleteAdminAPIFamilies(ctx, []string{apiDefinitionID})
}

// DeleteAdminAPIFamilies removes every index document for the given apiDefinitionIds.
func (m *Meili) DeleteAdminAPIFamilies(ctx context.Context, apiDefinitionIDs []string) error {
	return m.deleteAdminByIDFilter(ctx, "delete API family", "apiDefinitionId", apiDefinitionIDs)
}

func (m *Meili) deleteAdminByIDFilter(ctx context.Context, op, attr string, rawIDs []string) error {
	seen := make(map[string]bool, len(rawIDs))
	ids := make([]string, 0, len(rawIDs))
	for _, id := range rawIDs {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil
	}
	// POST /documents/delete is the filter-deletion endpoint. DELETE
	// /documents ignores the filter body in Meilisearch v1.55 and deletes the
	// whole index (found by P4-T004's real reader run); the admin path carried
	// the same latent defect.
	for start := 0; start < len(ids); start += adminDeleteFilterBatchSize {
		slice := ids[start:min(start+adminDeleteFilterBatchSize, len(ids))]
		var filter string
		if len(slice) == 1 {
			filter = fmt.Sprintf("%s = %q", attr, slice[0])
		} else {
			quoted := make([]string, len(slice))
			for i, id := range slice {
				quoted[i] = fmt.Sprintf("%q", id)
			}
			filter = fmt.Sprintf("%s IN [%s]", attr, strings.Join(quoted, ", "))
		}
		var task meiliTask
		body := map[string]any{"filter": filter}
		if err := m.request(ctx, op, http.MethodPost, "/indexes/"+AdminIndexUID+"/documents/delete", nil, body, &task); err != nil {
			return err
		}
		if err := m.awaitTask(ctx, task); err != nil {
			return err
		}
	}
	return nil
}

// AdminIndexDocument is one raw index document as read back for rebuild
// reconciliation (field set asserted against the closed schema by callers).
type AdminIndexDocument struct {
	DocumentKey string `json:"documentKey"`
}

// ListAdminProjectKeys returns every indexed document key of one project.
// It drives rebuild cleanup: keys present in the index but absent from the
// truth tables are stale and must go.
func (m *Meili) ListAdminProjectKeys(ctx context.Context, projectID string) (map[string]bool, error) {
	keys := map[string]bool{}
	offset := 0
	for {
		var page struct {
			Results []AdminIndexDocument `json:"results"`
			Total   int                  `json:"total"`
		}
		query := url.Values{
			"filter": {fmt.Sprintf("projectId = %q", projectID)},
			"limit":  {fmt.Sprintf("%d", meiliDocumentClause)},
			"offset": {fmt.Sprintf("%d", offset)},
			"fields": {"documentKey"},
		}
		if err := m.request(ctx, "list documents", http.MethodGet, "/indexes/"+AdminIndexUID+"/documents", query, nil, &page); err != nil {
			return nil, err
		}
		for _, result := range page.Results {
			keys[result.DocumentKey] = true
		}
		offset += len(page.Results)
		if len(page.Results) == 0 || offset >= page.Total {
			return keys, nil
		}
	}
}

func (m *Meili) listDistinctIndexAttr(ctx context.Context, op, indexUID, attr string, getAttr func(json.RawMessage) string) ([]string, error) {
	seen := map[string]bool{}
	offset := 0
	for {
		var page struct {
			Results []json.RawMessage `json:"results"`
			Total   int               `json:"total"`
		}
		query := url.Values{
			"limit":  {fmt.Sprintf("%d", meiliDocumentClause)},
			"offset": {fmt.Sprintf("%d", offset)},
			"fields": {attr},
		}
		if err := m.request(ctx, op, http.MethodGet, "/indexes/"+indexUID+"/documents", query, nil, &page); err != nil {
			if ignoreIndexNotFound(err) == nil {
				return nil, nil
			}
			return nil, err
		}
		for _, result := range page.Results {
			if id := getAttr(result); id != "" {
				seen[id] = true
			}
		}
		offset += len(page.Results)
		if len(page.Results) == 0 || offset >= page.Total {
			out := make([]string, 0, len(seen))
			for id := range seen {
				out = append(out, id)
			}
			return out, nil
		}
	}
}

// ListAdminIndexedProjectIDs returns every distinct projectId currently present
// in the admin index so full rebuilds can purge orphaned project slices.
func (m *Meili) ListAdminIndexedProjectIDs(ctx context.Context) ([]string, error) {
	return m.listDistinctIndexAttr(ctx, "list admin project ids", AdminIndexUID, "projectId", func(raw json.RawMessage) string {
		var doc struct {
			ProjectID string `json:"projectId"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			return ""
		}
		return doc.ProjectID
	})
}

// DeleteAdminProjectFamily removes every admin document belonging to projectID.
func (m *Meili) DeleteAdminProjectFamily(ctx context.Context, projectID string) error {
	return m.deleteAdminByIDFilter(ctx, "delete admin project family", "projectId", []string{projectID})
}

// AddReaderDocuments validates, writes and awaits one batch. The whole current
// Publication family is written in a single Meilisearch task, which the engine
// applies atomically: a failure leaves the previous family untouched, so a
// failed activation switch can never expose a half publication.
func (m *Meili) AddReaderDocuments(ctx context.Context, documents []ReaderDocument) error {
	if len(documents) == 0 {
		return nil
	}
	for _, document := range documents {
		verdict, issues, err := ValidateReaderDocument(document)
		if err != nil {
			return fmt.Errorf("reader projection %s: encode: %w", document.DocumentKey, err)
		}
		if verdict != VerdictValid {
			return fmt.Errorf("reader projection %s: %s", document.DocumentKey, describeIssues(issues))
		}
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+ReaderIndexUID+"/documents", nil, documents, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// AddReaderFaqDocuments validates, writes and awaits one reader FAQ batch.
func (m *Meili) AddReaderFaqDocuments(ctx context.Context, faqs []ReaderFaqDocument) error {
	if len(faqs) == 0 {
		return nil
	}
	for _, faq := range faqs {
		encoded, err := json.Marshal(faq)
		if err != nil {
			return fmt.Errorf("reader FAQ projection %s: encode: %w", faq.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("reader FAQ projection %s: decode: %w", faq.DocumentKey, err)
		}
		verdict, issues := ValidateReader(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("reader FAQ projection %s: %s", faq.DocumentKey, describeIssues(issues))
		}
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+ReaderIndexUID+"/documents", nil, faqs, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// AddReaderAPIDocuments validates, writes and awaits one reader API batch.
func (m *Meili) AddReaderAPIDocuments(ctx context.Context, apis []ReaderAPIDocument) error {
	if len(apis) == 0 {
		return nil
	}
	for _, api := range apis {
		encoded, err := json.Marshal(api)
		if err != nil {
			return fmt.Errorf("reader API projection %s: encode: %w", api.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("reader API projection %s: decode: %w", api.DocumentKey, err)
		}
		verdict, issues := ValidateReader(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("reader API projection %s: %s", api.DocumentKey, describeIssues(issues))
		}
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+ReaderIndexUID+"/documents", nil, apis, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// AddReaderFamily writes the whole current Publication family — documents,
// FAQs and API definitions — in one Meilisearch task. The engine applies one
// documents task atomically, so a failed activation switch can never expose a
// half family.
func (m *Meili) AddReaderFamily(ctx context.Context, documents []ReaderDocument, faqs []ReaderFaqDocument, apis []ReaderAPIDocument) error {
	if len(documents) == 0 && len(faqs) == 0 && len(apis) == 0 {
		return nil
	}
	batch := make([]any, 0, len(documents)+len(faqs)+len(apis))
	for _, document := range documents {
		encoded, err := json.Marshal(document)
		if err != nil {
			return fmt.Errorf("reader projection %s: encode: %w", document.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("reader projection %s: decode: %w", document.DocumentKey, err)
		}
		verdict, issues := ValidateReader(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("reader projection %s: %s", document.DocumentKey, describeIssues(issues))
		}
		batch = append(batch, document)
	}
	for _, faq := range faqs {
		encoded, err := json.Marshal(faq)
		if err != nil {
			return fmt.Errorf("reader FAQ projection %s: encode: %w", faq.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("reader FAQ projection %s: decode: %w", faq.DocumentKey, err)
		}
		verdict, issues := ValidateReader(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("reader FAQ projection %s: %s", faq.DocumentKey, describeIssues(issues))
		}
		batch = append(batch, faq)
	}
	for _, api := range apis {
		encoded, err := json.Marshal(api)
		if err != nil {
			return fmt.Errorf("reader API projection %s: encode: %w", api.DocumentKey, err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return fmt.Errorf("reader API projection %s: decode: %w", api.DocumentKey, err)
		}
		verdict, issues := ValidateReader(decoded)
		if verdict != VerdictValid {
			return fmt.Errorf("reader API projection %s: %s", api.DocumentKey, describeIssues(issues))
		}
		batch = append(batch, api)
	}
	var task meiliTask
	if err := m.request(ctx, "add documents", http.MethodPost, "/indexes/"+ReaderIndexUID+"/documents", nil, batch, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// DeleteReaderDocument removes one reader document by its engine primary key
// (indexId) and awaits the task.
func (m *Meili) DeleteReaderDocument(ctx context.Context, indexID string) error {
	var task meiliTask
	if err := m.request(ctx, "delete document", http.MethodDelete, "/indexes/"+ReaderIndexUID+"/documents/"+url.PathEscape(indexID), nil, nil, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// DeleteReaderDocuments removes many reader primary keys in bounded batches.
func (m *Meili) DeleteReaderDocuments(ctx context.Context, indexIDs []string) error {
	if len(indexIDs) == 0 {
		return nil
	}
	return m.deleteDocumentsBatch(ctx, ReaderIndexUID, "delete reader documents", indexIDs)
}

// DeleteReaderSiteFamily removes every reader document of one Site. It is the
// deactivation/no-serving-publication path: a deactivated Site must not leave
// a stale family behind even though query-time gating already refuses service.
func (m *Meili) DeleteReaderSiteFamily(ctx context.Context, siteID string) error {
	var task meiliTask
	body := map[string]any{"filter": fmt.Sprintf("siteId = %q", siteID)}
	if err := m.request(ctx, "delete site family", http.MethodPost, "/indexes/"+ReaderIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// DeleteReaderOtherPublications removes every reader document of one Site
// whose publicationId is not the current head. It runs only after the new
// family was written and awaited, so the old family disappears as a whole
// instead of document by document.
func (m *Meili) DeleteReaderOtherPublications(ctx context.Context, siteID, publicationID string) error {
	var task meiliTask
	body := map[string]any{"filter": fmt.Sprintf("siteId = %q AND publicationId != %q", siteID, publicationID)}
	if err := m.request(ctx, "delete other publication families", http.MethodPost, "/indexes/"+ReaderIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// ReaderIndexDocument is one raw reader index document as read back for
// rebuild reconciliation.
type ReaderIndexDocument struct {
	DocumentKey string `json:"documentKey"`
}

// ListReaderSiteKeys returns every indexed reader document key of one Site,
// across all Publication families. Rebuild uses it to delete keys that no
// longer have truth in the current serving Publication.
func (m *Meili) ListReaderSiteKeys(ctx context.Context, siteID string) (map[string]bool, error) {
	keys := map[string]bool{}
	offset := 0
	for {
		var page struct {
			Results []ReaderIndexDocument `json:"results"`
			Total   int                   `json:"total"`
		}
		query := url.Values{
			"filter": {fmt.Sprintf("siteId = %q", siteID)},
			"limit":  {fmt.Sprintf("%d", meiliDocumentClause)},
			"offset": {fmt.Sprintf("%d", offset)},
			"fields": {"documentKey"},
		}
		if err := m.request(ctx, "list reader documents", http.MethodGet, "/indexes/"+ReaderIndexUID+"/documents", query, nil, &page); err != nil {
			return nil, err
		}
		for _, result := range page.Results {
			keys[result.DocumentKey] = true
		}
		offset += len(page.Results)
		if len(page.Results) == 0 || offset >= page.Total {
			return keys, nil
		}
	}
}

// ListReaderIndexedSiteIDs returns every distinct siteId currently present in
// the reader index so full rebuilds can purge orphaned site slices.
func (m *Meili) ListReaderIndexedSiteIDs(ctx context.Context) ([]string, error) {
	return m.listDistinctIndexAttr(ctx, "list reader site ids", ReaderIndexUID, "siteId", func(raw json.RawMessage) string {
		var doc struct {
			SiteID string `json:"siteId"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			return ""
		}
		return doc.SiteID
	})
}

// SearchQueryParams configures an admin search request.
type SearchQueryParams struct {
	Q                     string
	Filter                string
	Offset                int
	Limit                 int
	Facets                []string
	AttributesToHighlight []string
	AttributesToCrop      []string
	CropLength            int
}

// AdminDocumentFormatted holds highlighted or cropped attributes returned by Meilisearch.
type AdminDocumentFormatted struct {
	Title    string `json:"title,omitempty"`
	BodyText string `json:"bodyText,omitempty"`
}

// AdminSearchHit is one raw admin hit of either document type. FAQ fields are
// zero for Document hits and Document-only fields are zero for FAQ hits.
type AdminSearchHit struct {
	AdminDocument
	FaqID           string   `json:"faqId,omitempty"`
	FaqCategoryIDs  []string `json:"faqCategoryIds,omitempty"`
	APIDefinitionID string   `json:"apiDefinitionId,omitempty"`
	DefinitionRev   *int64   `json:"definitionRevision,omitempty"`
	APIVersion      *string  `json:"apiVersion,omitempty"`
	OpenapiVersion  *string  `json:"openapiVersion,omitempty"`
	APILifecycle    string   `json:"lifecycle,omitempty"`
	APIValidation   *string  `json:"validationState,omitempty"`
}

// AdminSearchResultHit is one hit with optional formatted highlight snippets.
type AdminSearchResultHit struct {
	AdminSearchHit
	Formatted *AdminDocumentFormatted `json:"_formatted,omitempty"`
}

// AdminSearchResult represents the raw search response from Meilisearch.
type AdminSearchResult struct {
	Hits               []AdminSearchResultHit    `json:"hits"`
	Query              string                    `json:"query"`
	Offset             int                       `json:"offset"`
	Limit              int                       `json:"limit"`
	EstimatedTotalHits int                       `json:"estimatedTotalHits"`
	TotalHits          int                       `json:"totalHits"`
	FacetDistribution  map[string]map[string]int `json:"facetDistribution"`
}

// SearchAdmin executes an administrative search against the isolated admin index.
func (m *Meili) SearchAdmin(ctx context.Context, params SearchQueryParams) (*AdminSearchResult, error) {
	var result AdminSearchResult
	if err := m.request(ctx, "search admin documents", http.MethodPost, "/indexes/"+AdminIndexUID+"/search", nil, searchRequestBody(params), &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// searchRequestBody builds the shared search-post body: query, paging, the
// query-time filter, facets and the fixed <mark> highlight/crop contract. The
// admin and reader indexes share this shape but never an index or a query path.
func searchRequestBody(params SearchQueryParams) map[string]any {
	body := map[string]any{
		"q":      params.Q,
		"offset": params.Offset,
		"limit":  params.Limit,
	}
	if params.Filter != "" {
		body["filter"] = params.Filter
	}
	if len(params.Facets) > 0 {
		body["facets"] = params.Facets
	}
	if len(params.AttributesToHighlight) > 0 {
		body["attributesToHighlight"] = params.AttributesToHighlight
		body["highlightPreTag"] = "<mark>"
		body["highlightPostTag"] = "</mark>"
	}
	if len(params.AttributesToCrop) > 0 {
		body["attributesToCrop"] = params.AttributesToCrop
		if params.CropLength > 0 {
			body["cropLength"] = params.CropLength
		}
	}
	return body
}

// ReaderDocumentFormatted holds highlighted or cropped attributes returned by Meilisearch.
type ReaderDocumentFormatted struct {
	Title    string `json:"title,omitempty"`
	BodyText string `json:"bodyText,omitempty"`
}

// ReaderSearchHit is one raw reader hit of either document type. FAQ fields
// are zero for Document hits and Document-only fields are zero for FAQ hits.
type ReaderSearchHit struct {
	ReaderDocument
	FaqID           string `json:"faqId,omitempty"`
	APIDefinitionID string `json:"apiDefinitionId,omitempty"`
}

// ReaderSearchResultHit is one reader hit with optional formatted highlight snippets.
type ReaderSearchResultHit struct {
	ReaderSearchHit
	Formatted *ReaderDocumentFormatted `json:"_formatted,omitempty"`
}

// ReaderSearchResult represents the raw search response from the reader index.
type ReaderSearchResult struct {
	Hits               []ReaderSearchResultHit   `json:"hits"`
	Query              string                    `json:"query"`
	Offset             int                       `json:"offset"`
	Limit              int                       `json:"limit"`
	EstimatedTotalHits int                       `json:"estimatedTotalHits"`
	TotalHits          int                       `json:"totalHits"`
	FacetDistribution  map[string]map[string]int `json:"facetDistribution"`
}

// SearchReader executes an anonymous reader search against the isolated reader
// index. The caller owns the query-time gate; the filter always pins siteId
// and the database's current publicationId, so a stale family left behind by a
// failed delete can never be served (P4-T005).
func (m *Meili) SearchReader(ctx context.Context, params SearchQueryParams) (*ReaderSearchResult, error) {
	var result ReaderSearchResult
	if err := m.request(ctx, "search reader documents", http.MethodPost, "/indexes/"+ReaderIndexUID+"/search", nil, searchRequestBody(params), &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func describeIssues(issues []Issue) string {
	parts := make([]string, 0, len(issues))
	for _, issue := range issues {
		parts = append(parts, issue.Path+": "+issue.Message)
	}
	return strings.Join(parts, "; ")
}
