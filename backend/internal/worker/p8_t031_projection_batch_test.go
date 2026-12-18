package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

func TestCoalesceAdminTargetsDeduplicatesAndSubsumes(t *testing.T) {
	locEn := "en"
	locZh := "zh-CN"
	envelopes := []search.ChangeEnvelope{
		// 10 rapid draft-saves on doc-1/en should collapse to 1 target.
		{ID: "e1", ProjectID: "p1", Operation: "draft-save", Target: search.Target{Kind: "document_working_copy", ID: "doc-1", Locale: &locEn}},
		{ID: "e2", ProjectID: "p1", Operation: "draft-save", Target: search.Target{Kind: "document_working_copy", ID: "doc-1", Locale: &locEn}},
		{ID: "e3", ProjectID: "p1", Operation: "draft-save", Target: search.Target{Kind: "document_working_copy", ID: "doc-1", Locale: &locZh}},
		// doc-2 has both variant draft-save and document-level update: both whole-entity
		// and explicit variant targets stay so variant deletions in mixed batches never drop missingVariants.
		{ID: "e4", ProjectID: "p1", Operation: "draft-save", Target: search.Target{Kind: "document_working_copy", ID: "doc-2", Locale: &locEn}},
		{ID: "e5", ProjectID: "p1", Operation: "document-create", Target: search.Target{Kind: "document", ID: "doc-2"}},
		// FAQ: faq-1 keeps both whole-entity and explicit locale targets; faq-2 stays variant-level.
		{ID: "e6", ProjectID: "p1", Operation: "faq-draft-save", Target: search.Target{Kind: "faq_working_copy", ID: "faq-1", Locale: &locEn}},
		{ID: "e7", ProjectID: "p1", Operation: "faq-create", Target: search.Target{Kind: "faq", ID: "faq-1"}},
		{ID: "e8", ProjectID: "p1", Operation: "faq-draft-save", Target: search.Target{Kind: "faq_working_copy", ID: "faq-2", Locale: &locZh}},
		// API: deduplicated by ID.
		{ID: "e9", ProjectID: "p1", Operation: "api-definition-create", Target: search.Target{Kind: "api_definition", ID: "api-1"}},
		{ID: "e10", ProjectID: "p1", Operation: "api-definition-revision-import", Target: search.Target{Kind: "api_definition_revision", ID: "api-1"}},
	}

	got := coalesceAdminEnvelopes(envelopes, nil)
	wantDocs := []search.ProjectionTarget{
		{DocumentID: "doc-1", Locale: "en"},
		{DocumentID: "doc-1", Locale: "zh-CN"},
		{DocumentID: "doc-2", Locale: ""},
		{DocumentID: "doc-2", Locale: "en"},
	}
	if len(got.docTargets) != len(wantDocs) {
		t.Fatalf("docTargets len = %d, want %d (%+v)", len(got.docTargets), len(wantDocs), got.docTargets)
	}
	for i, w := range wantDocs {
		if got.docTargets[i] != w {
			t.Fatalf("docTargets[%d] = %+v, want %+v", i, got.docTargets[i], w)
		}
	}
	wantFaqs := []search.FaqTarget{
		{FaqID: "faq-1", Locale: ""},
		{FaqID: "faq-1", Locale: "en"},
		{FaqID: "faq-2", Locale: "zh-CN"},
	}
	if len(got.faqTargets) != len(wantFaqs) {
		t.Fatalf("faqTargets len = %d, want %d (%+v)", len(got.faqTargets), len(wantFaqs), got.faqTargets)
	}
	for i, w := range wantFaqs {
		if got.faqTargets[i] != w {
			t.Fatalf("faqTargets[%d] = %+v, want %+v", i, got.faqTargets[i], w)
		}
	}
	if len(got.apiTargets) != 1 || got.apiTargets[0].ApiDefinitionID != "api-1" {
		t.Fatalf("apiTargets = %+v, want [{api-1}]", got.apiTargets)
	}

	// Permission and irrelevant events acknowledge cleanly while unknown kinds fail isolated per event.
	mkPayload := func(id, kind, op string) []byte {
		b, _ := json.Marshal(map[string]any{
			"id": id, "eventType": CoreChangeEventType, "schemaVersion": 1,
			"projectId": "p1", "operation": op, "change": "update",
			"target": map[string]any{"kind": kind, "id": "agg1"}, "occurredAt": "2026-12-18T00:00:00Z",
		})
		return b
	}
	batchHandler := AdminSearchBatchProjectionHandler(nil, nil, NewLogger("error"))
	errs := batchHandler(context.Background(), []Event{
		{ID: "perm1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "agg1", Payload: mkPayload("perm1", "space_grant", "permissions-update")},
		{ID: "irr1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "agg1", Payload: mkPayload("irr1", "asset", "asset-create")},
		{ID: "unk1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "agg1", Payload: mkPayload("unk1", "not_a_known_kind", "x")},
	})
	if errs["perm1"] != nil || errs["irr1"] != nil {
		t.Fatalf("permission/irrelevant events must produce nil errors, got %v", errs)
	}
	if errs["unk1"] == nil || !strings.Contains(errs["unk1"].Error(), "no admin classification") {
		t.Fatalf("unknown kind must fail isolated per event, got %v", errs["unk1"])
	}
}

type fakeBatchRows struct {
	pgx.Rows
	items [][]any
	idx   int
}

func (r *fakeBatchRows) Next() bool {
	if r.idx >= len(r.items) {
		return false
	}
	r.idx++
	return true
}

func (r *fakeBatchRows) Scan(dest ...any) error {
	row := r.items[r.idx-1]
	for i := range dest {
		switch d := dest[i].(type) {
		case *string:
			*d = row[i].(string)
		case *[]byte:
			*d = row[i].([]byte)
		case *time.Time:
			*d = row[i].(time.Time)
		case *int:
			*d = row[i].(int)
		}
	}
	return nil
}

func (r *fakeBatchRows) Err() error { return nil }
func (r *fakeBatchRows) Close()     {}

type fakeBatchTx struct {
	pgx.Tx
	pool   *fakeBatchPool
	id     int
	closed bool
}

func (tx *fakeBatchTx) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	tx.pool.mu.Lock()
	defer tx.pool.mu.Unlock()
	tx.pool.sqls = append(tx.pool.sqls, sql)
	if strings.Contains(sql, "WITH claimed AS") {
		if tx.pool.claimedReturned {
			return &fakeBatchRows{}, nil
		}
		tx.pool.claimedReturned = true
		var items [][]any
		for _, ev := range tx.pool.events {
			items = append(items, []any{ev.ID, ev.ProjectID, ev.Type, ev.AggregateID, ev.Payload, ev.OccurredAt, ev.AvailableAt, ev.Attempts})
		}
		return &fakeBatchRows{items: items}, nil
	}
	if strings.Contains(sql, "UPDATE outbox_events") && strings.Contains(sql, "RETURNING id") {
		ids := args[0].([]string)
		var items [][]any
		for _, id := range ids {
			tx.pool.markedProcessed = append(tx.pool.markedProcessed, id)
			items = append(items, []any{id})
		}
		return &fakeBatchRows{items: items}, nil
	}
	return &fakeBatchRows{}, nil
}

func (tx *fakeBatchTx) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	tx.pool.mu.Lock()
	defer tx.pool.mu.Unlock()
	tx.pool.sqls = append(tx.pool.sqls, sql)
	if strings.Contains(sql, "UPDATE outbox_events") && strings.Contains(sql, "RETURNING attempts") {
		id := args[0].(string)
		tx.pool.markedFailed = append(tx.pool.markedFailed, id)
		nextAttempts := 1
		for _, ev := range tx.pool.events {
			if ev.ID == id {
				nextAttempts = ev.Attempts + 1
				break
			}
		}
		return fakeWorkerRow{scanFn: func(dest ...any) error {
			*(dest[0].(*int)) = nextAttempts
			return nil
		}}
	}
	return fakeWorkerRow{scanFn: func(_ ...any) error { return pgx.ErrNoRows }}
}

func (tx *fakeBatchTx) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	tx.pool.mu.Lock()
	defer tx.pool.mu.Unlock()
	tx.pool.sqls = append(tx.pool.sqls, sql)
	if strings.Contains(sql, "SET available_at = clock_timestamp()") {
		switch ids := args[0].(type) {
		case []string:
			tx.pool.releasedLeases = append(tx.pool.releasedLeases, ids...)
		case string:
			tx.pool.releasedLeases = append(tx.pool.releasedLeases, ids)
		}
	}
	return pgconn.NewCommandTag("UPDATE 1"), nil
}

func (tx *fakeBatchTx) Commit(_ context.Context) error {
	if !tx.closed {
		tx.closed = true
		tx.pool.openTxs.Add(-1)
		tx.pool.commits.Add(1)
	}
	return nil
}

func (tx *fakeBatchTx) Rollback(_ context.Context) error {
	if !tx.closed {
		tx.closed = true
		tx.pool.openTxs.Add(-1)
	}
	return nil
}

type fakeBatchPool struct {
	mu              sync.Mutex
	events          []Event
	claimedReturned bool
	openTxs         atomic.Int32
	commits         atomic.Int32
	txSeq           atomic.Int32
	sqls            []string
	markedProcessed []string
	markedFailed    []string
	releasedLeases  []string
}

func (p *fakeBatchPool) Begin(_ context.Context) (pgx.Tx, error) {
	p.openTxs.Add(1)
	return &fakeBatchTx{pool: p, id: int(p.txSeq.Add(1))}, nil
}

func (p *fakeBatchPool) Close() {}

func TestWorkerProcessBatchClaimsHandlesAndRecordsInTwoTransactions(t *testing.T) {
	now := time.Now()
	pool := &fakeBatchPool{
		events: []Event{
			{ID: "b1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d1", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now},
			{ID: "b2", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d2", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now},
			{ID: "b3", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d3", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now},
		},
	}
	var openDuringHandler int32 = -1
	w := New(pool, Config{
		MaxAttempts:          3,
		RetryBackoff:         time.Second,
		PollInterval:         10 * time.Millisecond,
		OutboxBatchSize:      10,
		SearchCoalesceWindow: 0,
	}, NewLogger("error"), map[string]Handler{}).WithBatchHandler(CoreChangeEventType, func(_ context.Context, events []Event) map[string]error {
		openDuringHandler = pool.openTxs.Load()
		if len(events) != 3 {
			t.Fatalf("expected 3 events in batch, got %d", len(events))
		}
		return map[string]error{
			"b2": errors.New("simulated failure"),
		}
	})

	claimed, err := w.ProcessBatch(context.Background())
	if err != nil || claimed != 3 {
		t.Fatalf("ProcessBatch = (%d, %v), want (3, nil)", claimed, err)
	}
	if openDuringHandler != 0 {
		t.Fatalf("expected 0 open DB transactions during batch handler execution, got %d", openDuringHandler)
	}
	if pool.commits.Load() != 2 {
		t.Fatalf("expected exactly 2 committed transactions (claim + outcome), got %d", pool.commits.Load())
	}
	if len(pool.markedProcessed) != 2 || len(pool.markedFailed) != 1 || pool.markedFailed[0] != "b2" {
		t.Fatalf("unexpected outcomes: processed=%v failed=%v", pool.markedProcessed, pool.markedFailed)
	}

	// Shutdown cancellation must release leases without counting attempts.
	cancelPool := &fakeBatchPool{
		events: []Event{
			{ID: "c1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d1", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now},
			{ID: "c2", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d2", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now},
		},
	}
	ctx, cancel := context.WithCancel(context.Background())
	cw := New(cancelPool, Config{MaxAttempts: 3, RetryBackoff: time.Second, OutboxBatchSize: 10}, NewLogger("error"), nil).
		WithBatchHandler(CoreChangeEventType, func(c context.Context, _ []Event) map[string]error {
			cancel()
			return map[string]error{"c1": c.Err(), "c2": c.Err()}
		})
	claimed, err = cw.ProcessBatch(ctx)
	if err != nil || claimed != 0 {
		t.Fatalf("cancelled ProcessBatch = (%d, %v), want (0, nil)", claimed, err)
	}
	if len(cancelPool.releasedLeases) != 2 || len(cancelPool.markedFailed) != 0 {
		t.Fatalf("expected lease release on cancel without failure attempts, released=%v failed=%v", cancelPool.releasedLeases, cancelPool.markedFailed)
	}

	// Dead-letter threshold in ProcessBatch invokes deadLetter hook cleanly.
	var deadHookIDs []string
	dlPool := &fakeBatchPool{
		events: []Event{
			{ID: "dl1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d1", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now, Attempts: 2},
			{ID: "ok1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "d2", Payload: []byte(`{}`), OccurredAt: now, AvailableAt: now, Attempts: 0},
		},
	}
	dlw := New(dlPool, Config{MaxAttempts: 3, RetryBackoff: time.Second, OutboxBatchSize: 10}, NewLogger("error"), nil).
		WithDeadLetter(func(_ context.Context, _ pgx.Tx, ev Event) error {
			deadHookIDs = append(deadHookIDs, ev.ID)
			return nil
		}).
		WithBatchHandler(CoreChangeEventType, func(_ context.Context, _ []Event) map[string]error {
			return map[string]error{"dl1": errors.New("terminal fail")}
		})
	claimed, err = dlw.ProcessBatch(context.Background())
	if err != nil || claimed != 2 {
		t.Fatalf("dead-letter ProcessBatch = (%d, %v), want (2, nil)", claimed, err)
	}
	if len(deadHookIDs) != 1 || deadHookIDs[0] != "dl1" || len(dlPool.markedProcessed) != 1 || dlPool.markedProcessed[0] != "ok1" {
		t.Fatalf("unexpected dead-letter batch outcome: dead=%v processed=%v", deadHookIDs, dlPool.markedProcessed)
	}
}

type p8t031StubMeili struct {
	server           *httptest.Server
	mu               sync.Mutex
	adminPostCount   atomic.Int32
	readerPostCount  atomic.Int32
	adminDocs        map[string]map[string]any
	adminChunks      map[string]map[string]any
	readerDocs       map[string]map[string]any
	adminPostBodies  [][]map[string]any
	forceAdmin503    atomic.Bool
	onAdminDocPost   func(docs []map[string]any)
	onReaderDocPost  func(docs []map[string]any)
	onAdminChunkPost func(docs []map[string]any)
}

func newP8T031StubMeili() *p8t031StubMeili {
	st := &p8t031StubMeili{
		adminDocs:   make(map[string]map[string]any),
		adminChunks: make(map[string]map[string]any),
		readerDocs:  make(map[string]map[string]any),
	}
	var taskSeq atomic.Int64
	st.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/tasks/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "succeeded"})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.AdminIndexUID+"/documents":
			if st.forceAdmin503.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"code":"internal"}`))
				return
			}
			var docs []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&docs)
			st.adminPostCount.Add(1)
			st.mu.Lock()
			st.adminPostBodies = append(st.adminPostBodies, docs)
			for _, d := range docs {
				if id, ok := d["indexId"].(string); ok {
					st.adminDocs[id] = d
				}
			}
			cb := st.onAdminDocPost
			st.mu.Unlock()
			if cb != nil {
				cb(docs)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.AdminIndexUID+"/documents/delete-batch":
			var ids []string
			_ = json.NewDecoder(r.Body).Decode(&ids)
			st.mu.Lock()
			for _, id := range ids {
				delete(st.adminDocs, id)
			}
			st.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.AdminIndexUID+"/documents/delete":
			var body struct {
				Filter string `json:"filter"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			st.mu.Lock()
			for id, d := range st.adminDocs {
				for _, attr := range []string{"documentId", "faqId", "apiDefinitionId"} {
					if val, _ := d[attr].(string); val != "" && strings.Contains(body.Filter, fmt.Sprintf("%q", val)) {
						delete(st.adminDocs, id)
					}
				}
			}
			st.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.ReaderIndexUID+"/documents":
			var docs []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&docs)
			st.readerPostCount.Add(1)
			st.mu.Lock()
			for _, d := range docs {
				if id, ok := d["indexId"].(string); ok {
					st.readerDocs[id] = d
				}
			}
			cb := st.onReaderDocPost
			st.mu.Unlock()
			if cb != nil {
				cb(docs)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.ReaderIndexUID+"/documents/delete":
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents":
			var docs []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&docs)
			st.mu.Lock()
			for _, d := range docs {
				if id, ok := d["indexId"].(string); ok {
					st.adminChunks[id] = d
				}
			}
			cb := st.onAdminChunkPost
			st.mu.Unlock()
			if cb != nil {
				cb(docs)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodGet && r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents":
			filter := r.URL.Query().Get("filter")
			st.mu.Lock()
			results := make([]map[string]any, 0, len(st.adminChunks))
			for _, d := range st.adminChunks {
				if filter != "" {
					matched := true
					for _, attr := range []string{"projectId", "kind", "entityId", "locale"} {
						if strings.Contains(filter, attr+" = ") && !strings.Contains(filter, fmt.Sprintf("%s = %q", attr, fmt.Sprint(d[attr]))) {
							matched = false
							break
						}
					}
					if !matched {
						continue
					}
				}
				results = append(results, map[string]any{"chunkKey": d["chunkKey"], "indexId": d["indexId"]})
			}
			st.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"results": results, "total": len(results)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents/delete-batch":
			var ids []string
			_ = json.NewDecoder(r.Body).Decode(&ids)
			st.mu.Lock()
			for _, id := range ids {
				delete(st.adminChunks, id)
			}
			st.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents/delete":
			var body struct {
				Filter string `json:"filter"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			st.mu.Lock()
			for id, d := range st.adminChunks {
				if eid, _ := d["entityId"].(string); eid != "" && strings.Contains(body.Filter, fmt.Sprintf("%q", eid)) {
					delete(st.adminChunks, id)
				}
			}
			st.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		case r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch:
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{})
		}
	}))
	return st
}

func cleanupProjectOutboxAndContent(t *testing.T, pool *pgxpool.Pool, orgID, projID string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `DELETE FROM admin_chunk_projection_queue WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM search_projection_inbox WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_chunk_projection_inbox WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_chunk_embedding_cache WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_usage_events WHERE organization_id = $1`, orgID)
		tx, err := pool.Begin(ctx)
		if err == nil {
			_, _ = tx.Exec(ctx, `UPDATE outbox_events SET processed_at = COALESCE(processed_at, clock_timestamp()) WHERE project_id = $1`, projID)
			_, _ = tx.Exec(ctx, `SELECT set_config('docfabric.purge_processed_outbox', 'true', true)`)
			_, _ = tx.Exec(ctx, `DELETE FROM outbox_events WHERE project_id = $1`, projID)
			_ = tx.Commit(ctx)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM api_definition_revisions WHERE api_definition_id IN (SELECT id FROM api_definitions WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM api_definitions WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faq_working_copies WHERE faq_id IN (SELECT id FROM faqs WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faq_variants WHERE faq_id IN (SELECT id FROM faqs WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faqs WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM space_nodes WHERE space_id IN (SELECT id FROM spaces WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_working_copies WHERE document_id IN (SELECT id FROM documents WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM documents WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM spaces WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM organization_ai_settings WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id = $1`, orgID)
	})
}

func makeKDocJSON(text string) string {
	b, _ := json.Marshal(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Heading One"}}},
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}},
		},
	})
	return string(b)
}

func makeCoreChangePayload(id, projID, kind, targetID string, locale *string, op string) []byte {
	target := map[string]any{"kind": kind, "id": targetID}
	if locale != nil {
		target["locale"] = *locale
	}
	b, _ := json.Marshal(map[string]any{
		"id":            id,
		"eventType":     CoreChangeEventType,
		"schemaVersion": 1,
		"projectId":     projID,
		"operation":     op,
		"change":        "update",
		"target":        target,
		"occurredAt":    time.Now().UTC().Format(time.RFC3339Nano),
	})
	return b
}

func TestP8T031OutboxBatchClaimAndMicroBatchCoalescing(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t031mb-%d", time.Now().UnixNano())
	orgID, projID, spaceID := prefix+"-org", prefix+"-proj", prefix+"-spc"
	docA, docB, docDeleted, faqA, apiA := prefix+"-docA", prefix+"-docB", prefix+"-docDel", prefix+"-faqA", prefix+"-apiA"
	cleanupProjectOutboxAndContent(t, pool, orgID, projID)

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, prefix)
	userID := prefix + "-u1"
	mustExec(`INSERT INTO users(id,display_name) VALUES($1,'Test User')`, userID)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM document_working_copies WHERE document_id IN (SELECT id FROM documents WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM documents WHERE project_id = $1`, projID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, userID)
	})
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO spaces(id,project_id,name) VALUES($1,$2,'Main')`, spaceID, projID)
	mustExec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,$2,$3,'dm1'),($4,$2,$3,'dm2')`, docA, projID, spaceID, docB)
	mustExec(`INSERT INTO documents(id,project_id,space_id,metadata_version,deleted_at,deleted_by) VALUES($1,$2,$3,'dm3',now(),$4)`, docDeleted, projID, spaceID, userID)
	mustExec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en'),($2,'en')`, docA, docB)
	mustExec(`INSERT INTO document_variants(document_id,locale,deleted_at,deleted_by) VALUES($1,'fr',now(),$2)`, docA, userID)
	mustExec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
		($1,'en','wc10','Doc A','Public',$2::jsonb),
		($3,'en','wcB1','Doc B','Public',$4::jsonb)`,
		docA, makeKDocJSON("docA initial v10"), docB, makeKDocJSON("docB initial"))
	mustExec(`INSERT INTO faqs(id,project_id,metadata_version) VALUES($1,$2,'fm1')`, faqA, projID)
	mustExec(`INSERT INTO faq_variants(faq_id,locale) VALUES($1,'en')`, faqA)
	mustExec(`INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES($1,'en','fwc1','FAQ A?','Public',$2::jsonb)`, faqA, makeKDocJSON("faqA answer"))
	mustExec(`INSERT INTO api_definitions(id,project_id,slug,name,description,metadata_version) VALUES($1,$2,'orders','Orders API','Latest orders spec','am1')`, apiA, projID)

	en := "en"
	fr := "fr"
	insertEvent := func(id, kind, targetID string, loc *string, op string) {
		payload := makeCoreChangePayload(id, projID, kind, targetID, loc, op)
		mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,'core.change.v1',$3,$4::jsonb)`,
			id, projID, targetID, string(payload))
	}

	// 10 rapid draft-saves on docA + mixed whole-doc update & soft-deleted fr variant + soft-deleted doc family + FAQ + API + permission event.
	for i := 1; i <= 10; i++ {
		insertEvent(fmt.Sprintf("%s-da-%02d", prefix, i), "document_working_copy", docA, &en, "draft-save")
	}
	insertEvent(prefix+"-da-whole", "document", docA, nil, "document-restore")
	insertEvent(prefix+"-da-frdel", "document_variant", docA, &fr, "document-variant-delete")
	insertEvent(prefix+"-ddel-01", "document", docDeleted, nil, "document-delete")
	insertEvent(prefix+"-db-01", "document", docB, nil, "document-create")
	insertEvent(prefix+"-faq-01", "faq_working_copy", faqA, &en, "faq-draft-save")
	insertEvent(prefix+"-faq-02", "faq_working_copy", faqA, &en, "faq-draft-save")
	insertEvent(prefix+"-api-01", "api_definition", apiA, nil, "api-definition-create")
	insertEvent(prefix+"-api-02", "api_definition_revision", apiA, nil, "api-definition-revision-import")
	insertEvent(prefix+"-perm-01", "space_grant", spaceID, nil, "permissions-update")

	stub := newP8T031StubMeili()
	defer stub.server.Close()
	// Pre-populate stale deleted variant and deleted document family in Meilisearch to verify batch deletes in mixed batch.
	staleVariantKey := search.IndexKeyFormat(projID, docA, "fr")
	staleFamilyKey := search.IndexKeyFormat(projID, docDeleted, "en")
	stub.mu.Lock()
	stub.adminDocs[staleVariantKey] = map[string]any{"indexId": staleVariantKey, "documentId": docA, "locale": "fr"}
	stub.adminDocs[staleFamilyKey] = map[string]any{"indexId": staleFamilyKey, "documentId": docDeleted, "locale": "en"}
	stub.mu.Unlock()
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: stub.server.URL, APIKey: "mock"})
	if err != nil {
		t.Fatal(err)
	}

	cfg := testConfig()
	cfg.OutboxBatchSize = 50
	cfg.SearchCoalesceWindow = 400 * time.Millisecond

	logger := NewLogger("error")
	w := New(pool, cfg, logger, nil).WithBatchHandler(
		CoreChangeEventType,
		RouteCoreChangeBatchWithChunks(
			nil,
			AdminSearchBatchProjectionHandler(pool, engine, logger),
			ReaderSearchProjectionHandler(pool, engine, logger),
			nil,
			nil,
		),
	)

	// Stream two more saves mid-window to verify window expansion & convergence to v12 (avoid t.Fatalf inside goroutine).
	streamErr := make(chan error, 1)
	go func() {
		time.Sleep(80 * time.Millisecond)
		if _, err := pool.Exec(ctx, `UPDATE document_working_copies SET version='wc12', body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
			docA, makeKDocJSON("docA final converged v12")); err != nil {
			streamErr <- err
			return
		}
		for _, eid := range []string{prefix + "-da-11", prefix + "-da-12"} {
			p := makeCoreChangePayload(eid, projID, "document_working_copy", docA, &en, "draft-save")
			if _, err := pool.Exec(ctx, `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,'core.change.v1',$3,$4::jsonb)`,
				eid, projID, docA, string(p)); err != nil {
				streamErr <- err
				return
			}
		}
		streamErr <- nil
	}()

	claimed, err := w.ProcessBatch(ctx)
	if sErr := <-streamErr; sErr != nil {
		t.Fatalf("mid-window stream insert failed: %v", sErr)
	}
	if err != nil {
		t.Fatalf("ProcessBatch failed: %v", err)
	}
	if claimed != 21 {
		t.Fatalf("expected all 21 events claimed in coalesced batch, got %d", claimed)
	}

	if got := stub.adminPostCount.Load(); got != 1 {
		t.Fatalf("expected exactly 1 Meilisearch batch documents POST, got %d", got)
	}
	if got := stub.readerPostCount.Load(); got != 0 {
		t.Fatalf("expected 0 writes to reader index, got %d", got)
	}

	stub.mu.Lock()
	if len(stub.adminPostBodies) != 1 || len(stub.adminPostBodies[0]) != 4 {
		t.Fatalf("expected single batch payload with 4 deduplicated docs (docA,docB,faqA,apiA), got %d batches / %v",
			len(stub.adminPostBodies), stub.adminPostBodies)
	}
	docAEntry := stub.adminDocs[search.IndexKeyFormat(projID, docA, "en")]
	_, variantStillPresent := stub.adminDocs[staleVariantKey]
	_, familyStillPresent := stub.adminDocs[staleFamilyKey]
	stub.mu.Unlock()
	if variantStillPresent {
		t.Fatalf("deleted variant %s in mixed whole-entity batch must be purged from admin index", staleVariantKey)
	}
	if familyStillPresent {
		t.Fatalf("deleted document family %s must be purged from admin index", staleFamilyKey)
	}
	if docAEntry == nil || !strings.Contains(fmt.Sprint(docAEntry["bodyText"]), "docA final converged v12") {
		t.Fatalf("docA not converged to latest v12: %+v", docAEntry)
	}

	var permInboxCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM search_projection_inbox WHERE project_id=$1 AND event_id=$2`,
		projID, prefix+"-perm-01").Scan(&permInboxCount); err != nil {
		t.Fatal(err)
	}
	if permInboxCount != 0 {
		t.Fatalf("permission event must never write search_projection_inbox, got %d", permInboxCount)
	}

	var pendingLeft int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox_events WHERE project_id=$1 AND processed_at IS NULL`, projID).Scan(&pendingLeft); err != nil {
		t.Fatal(err)
	}
	if pendingLeft != 0 {
		t.Fatalf("expected 0 pending outbox events left, got %d", pendingLeft)
	}
}

func TestP8T031ZeroDBTransactionOrLockDuringMeilisearchIO(t *testing.T) {
	observerPool := requireDatabase(t)
	ctx := context.Background()

	// Dedicated MaxConns=1 worker pool with unique application_name to prove
	// zero open transactions, zero advisory locks, and zero held connections
	// during Meilisearch HTTP requests + task polling.
	workerPoolCfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	const appName = "p8t031-io-worker"
	workerPoolCfg.ConnConfig.RuntimeParams["application_name"] = appName
	workerPoolCfg.MaxConns = 1
	workerPool, err := pgxpool.NewWithConfig(ctx, workerPoolCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer workerPool.Close()

	prefix := fmt.Sprintf("p8t031io-%d", time.Now().UnixNano())
	orgID, projID, spaceID, userID := prefix+"-org", prefix+"-proj", prefix+"-spc", prefix+"-usr"
	docID, siteID, pubID, buildID, actID := prefix+"-doc", prefix+"-site", prefix+"-pub", prefix+"-bld", prefix+"-act"
	cleanupProjectOutboxAndContent(t, observerPool, orgID, projID)
	t.Cleanup(func() {
		conn, acquireErr := observerPool.Acquire(context.Background())
		if acquireErr == nil {
			_, _ = conn.Exec(context.Background(), `SET session_replication_role = replica`)
			_, _ = conn.Exec(context.Background(), `DELETE FROM publication_activations WHERE site_id=$1`, siteID)
			_, _ = conn.Exec(context.Background(), `DELETE FROM site_activation_heads WHERE site_id=$1`, siteID)
			_, _ = conn.Exec(context.Background(), `DELETE FROM publication_build_artifacts WHERE build_id=$1`, buildID)
			_, _ = conn.Exec(context.Background(), `DELETE FROM publication_builds WHERE id=$1`, buildID)
			_, _ = conn.Exec(context.Background(), `DELETE FROM publications WHERE id=$1`, pubID)
			_, _ = conn.Exec(context.Background(), `DELETE FROM sites WHERE id=$1`, siteID)
			_, _ = conn.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, userID)
			_, _ = conn.Exec(context.Background(), `SET session_replication_role = origin`)
			conn.Release()
		}
	})

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := observerPool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, prefix)
	mustExec(`INSERT INTO users(id,display_name) VALUES($1,'IO Tester')`, userID)
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO spaces(id,project_id,name) VALUES($1,$2,'Main')`, spaceID, projID)
	mustExec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,$2,$3,'dm1')`, docID, projID, spaceID)
	mustExec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, docID)
	mustExec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,'en','wc1','IO Doc','Public',$2::jsonb)`,
		docID, makeKDocJSON("zero tx lock body"))
	mustExec(`INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version) VALUES($1,$2,$3,$4,$5,'{"name":"Site"}'::jsonb,'sm1')`,
		siteID, projID, orgID, prefix+"-slug", userID)

	manifestBytes, _ := json.Marshal(map[string]any{
		"schema":        "publication",
		"version":       3,
		"publicationId": pubID,
		"site": map[string]any{
			"siteId":    siteID,
			"projectId": projID,
			"name":      "Site",
			"access":    map[string]any{"mode": "public"},
		},
		"theme": map[string]any{
			"name":   "Default",
			"tokens": map[string]any{"primaryColor": "#2563eb", "backgroundColor": "#ffffff", "textColor": "#111827", "fontFamily": "system-sans"},
		},
		"locales":    map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
		"navigation": []any{map[string]any{"targetLocale": "en", "items": []any{}}},
		"documents": []any{
			map[string]any{
				"documentId": docID,
				"spaceId":    spaceID,
				"revision":   1,
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience":   "Public",
				"title":      "IO Doc",
				"route":      "/en/io-doc",
				"body":       json.RawMessage(makeKDocJSON("published reader body")),
			},
		},
		"snippets":   []any{},
		"faqs":       []any{},
		"apis":       []any{},
		"assets":     []any{},
		"drawings":   []any{},
		"resolution": map[string]any{"hidden": []any{}, "archivedSpaces": []any{}},
		"excerpts":   []any{},
	})
	mustExec(`INSERT INTO publications(id,site_id,project_id,created_by,manifest,effective_theme,summary,metadata_version,snapshot_no)
		VALUES($1,$2,$3,$4,$5::jsonb,'{}'::jsonb,'{}'::jsonb,'pubm1',1)`, pubID, siteID, projID, userID, string(manifestBytes))
	mustExec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,build_no)
		VALUES($1,$2,$3,$4,$5,'bm1','queued',1)`, buildID, pubID, siteID, projID, userID)
	for _, st := range []string{"resolving", "validating", "building"} {
		mustExec(`UPDATE publication_builds SET state=$2 WHERE id=$1`, buildID, st)
	}
	mustExec(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
		VALUES($1,$2,repeat('a',64),4,'application/zip')`, buildID, prefix+"/artifact.zip")
	mustExec(`UPDATE publication_builds SET state='succeeded' WHERE id=$1`, buildID)
	headTx, err := observerPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := headTx.Exec(ctx, `UPDATE sites SET current_publication_id=$2 WHERE id=$1`, siteID, pubID); err != nil {
		t.Fatal(err)
	}
	if _, err := headTx.Exec(ctx, `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES($1,$2,'head1')`, siteID, buildID); err != nil {
		t.Fatal(err)
	}
	if _, err := headTx.Exec(ctx, `INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,mode,activated_by,metadata_version)
		VALUES($1,$2,$3,$4,$5,'explicit',$6,'actm1')`, actID, siteID, projID, pubID, buildID, userID); err != nil {
		t.Fatal(err)
	}
	if err := headTx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	assertZeroTxAndLocks := func(surface string) {
		for _, delay := range []time.Duration{20 * time.Millisecond, 100 * time.Millisecond, 130 * time.Millisecond} {
			time.Sleep(delay)
			var openXact, advisoryLocks int
			if qErr := observerPool.QueryRow(ctx, `
				SELECT count(*) FROM pg_stat_activity
				WHERE datname = current_database()
				  AND application_name = $1
				  AND xact_start IS NOT NULL`, appName).Scan(&openXact); qErr != nil {
				t.Errorf("%s observe pg_stat_activity: %v", surface, qErr)
			}
			if qErr := observerPool.QueryRow(ctx, `
				SELECT count(*) FROM pg_locks l
				JOIN pg_stat_activity a ON a.pid = l.pid
				WHERE a.datname = current_database()
				  AND a.application_name = $1
				  AND l.locktype = 'advisory'`, appName).Scan(&advisoryLocks); qErr != nil {
				t.Errorf("%s observe pg_locks: %v", surface, qErr)
			}
			if openXact != 0 || advisoryLocks != 0 {
				t.Errorf("%s held DB resources during Meilisearch I/O: openXact=%d advisoryLocks=%d", surface, openXact, advisoryLocks)
			}
		}
		probeCtx, cancelProbe := context.WithTimeout(ctx, 200*time.Millisecond)
		defer cancelProbe()
		var one int
		if pErr := workerPool.QueryRow(probeCtx, `SELECT 1`).Scan(&one); pErr != nil || one != 1 {
			t.Errorf("%s held MaxConns=1 worker pool connection during Meilisearch I/O: err=%v one=%d", surface, pErr, one)
		}
	}

	stub := newP8T031StubMeili()
	defer stub.server.Close()
	var sampledAdmin, sampledReader atomic.Bool
	stub.onAdminDocPost = func(_ []map[string]any) {
		sampledAdmin.Store(true)
		assertZeroTxAndLocks("admin")
	}
	stub.onReaderDocPost = func(_ []map[string]any) {
		sampledReader.Store(true)
		assertZeroTxAndLocks("reader")
	}

	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: stub.server.URL, APIKey: "mock"})
	if err != nil {
		t.Fatal(err)
	}

	en := "en"
	adminEvtPayload := makeCoreChangePayload(prefix+"-evt-adm", projID, "document_working_copy", docID, &en, "draft-save")
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,'core.change.v1',$3,$4::jsonb)`,
		prefix+"-evt-adm", projID, docID, string(adminEvtPayload))
	adminBatch := AdminSearchBatchProjectionHandler(workerPool, engine, NewLogger("error"))
	if errs := adminBatch(ctx, []Event{{
		ID: prefix + "-evt-adm", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID, Payload: adminEvtPayload,
	}}); len(errs) > 0 {
		t.Fatalf("admin batch failed: %v", errs)
	}
	if !sampledAdmin.Load() {
		t.Fatal("admin Meilisearch callback never fired")
	}

	readerEvtPayload := makeCoreChangePayload(prefix+"-evt-rdr", projID, "publication_activation", actID, nil, "publication-activate")
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,'core.change.v1',$3,$4::jsonb)`,
		prefix+"-evt-rdr", projID, actID, string(readerEvtPayload))
	readerHandler := ReaderSearchProjectionHandler(workerPool, engine, NewLogger("error"))
	if err := readerHandler(ctx, Event{
		ID: prefix + "-evt-rdr", ProjectID: projID, Type: CoreChangeEventType, AggregateID: actID, Payload: readerEvtPayload,
	}); err != nil {
		t.Fatalf("reader handler failed: %v", err)
	}
	if !sampledReader.Load() {
		t.Fatal("reader Meilisearch callback never fired")
	}
}

func TestP8T031CrashReplayIdempotencyAndDualIndexIsolation(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t031rp-%d", time.Now().UnixNano())
	orgID, projID, spaceID, docID := prefix+"-org", prefix+"-proj", prefix+"-spc", prefix+"-doc"
	cleanupProjectOutboxAndContent(t, pool, orgID, projID)

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, prefix)
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO spaces(id,project_id,name) VALUES($1,$2,'Main')`, spaceID, projID)
	mustExec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,$2,$3,'dm1')`, docID, projID, spaceID)
	mustExec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, docID)
	mustExec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,'en','wc1','Replay Doc','Public',$2::jsonb)`,
		docID, makeKDocJSON("replay v1"))

	en := "en"
	evtID := prefix + "-evt-1"
	payload := makeCoreChangePayload(evtID, projID, "document_working_copy", docID, &en, "draft-save")
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,'core.change.v1',$3,$4::jsonb)`,
		evtID, projID, docID, string(payload))

	stub := newP8T031StubMeili()
	defer stub.server.Close()
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: stub.server.URL, APIKey: "mock"})
	if err != nil {
		t.Fatal(err)
	}
	adminBatch := AdminSearchBatchProjectionHandler(pool, engine, NewLogger("error"))
	ev := Event{ID: evtID, ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID, Payload: payload}

	// 1. Initial projection succeeds.
	if errs := adminBatch(ctx, []Event{ev}); len(errs) != 0 {
		t.Fatalf("initial projection failed: %v", errs)
	}
	if stub.adminPostCount.Load() != 1 {
		t.Fatalf("expected 1 post, got %d", stub.adminPostCount.Load())
	}

	// 2. Duplicate delivery with intact inbox performs zero Meilisearch writes.
	if errs := adminBatch(ctx, []Event{ev}); len(errs) != 0 {
		t.Fatalf("inbox-hit replay failed: %v", errs)
	}
	if stub.adminPostCount.Load() != 1 {
		t.Fatalf("expected 0 new Meilisearch posts on inbox hit, got total %d", stub.adminPostCount.Load())
	}

	// 3. Crash-window replay (inbox row deleted) converges with zero duplicate index keys.
	mustExec(`DELETE FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2`, search.AdminSearchConsumer, evtID)
	if errs := adminBatch(ctx, []Event{ev}); len(errs) != 0 {
		t.Fatalf("crash-window replay failed: %v", errs)
	}
	if stub.adminPostCount.Load() != 2 {
		t.Fatalf("expected 2nd Meilisearch upsert on crash-window replay, got %d", stub.adminPostCount.Load())
	}
	stub.mu.Lock()
	docCount := len(stub.adminDocs)
	stub.mu.Unlock()
	if docCount != 1 {
		t.Fatalf("expected 1 unique document in admin index, got %d", docCount)
	}

	// 4. Concurrent save during in-flight Meilisearch I/O triggers stale-snapshot refresh to v2.
	mustExec(`DELETE FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2`, search.AdminSearchConsumer, evtID)
	var bumpOnce atomic.Bool
	stub.mu.Lock()
	stub.onAdminDocPost = func(_ []map[string]any) {
		if bumpOnce.CompareAndSwap(false, true) {
			_, _ = pool.Exec(ctx, `UPDATE document_working_copies SET version='wc2', body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
				docID, makeKDocJSON("concurrent save v2"))
		}
	}
	stub.mu.Unlock()
	if errs := adminBatch(ctx, []Event{ev}); len(errs) != 0 {
		t.Fatalf("concurrent-refresh projection failed: %v", errs)
	}
	stub.mu.Lock()
	stub.onAdminDocPost = nil
	refreshedDoc := stub.adminDocs[search.IndexKeyFormat(projID, docID, "en")]
	stub.mu.Unlock()
	if refreshedDoc == nil || !strings.Contains(fmt.Sprint(refreshedDoc["bodyText"]), "concurrent save v2") {
		t.Fatalf("expected refreshed document to converge to v2, got %+v", refreshedDoc)
	}

	// 5. Meilisearch 503 fails only the search trigger event, allowing outbox.probe
	// and permission events in the same worker cycle to commit independently.
	stub.forceAdmin503.Store(true)
	evtFail := prefix + "-evt-fail"
	evtPerm := prefix + "-evt-perm"
	evtProbe := prefix + "-evt-probe"
	pFail := makeCoreChangePayload(evtFail, projID, "document_working_copy", docID, &en, "draft-save")
	pPerm := makeCoreChangePayload(evtPerm, projID, "space_grant", spaceID, nil, "permissions-update")
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES
		($1,$2,'core.change.v1',$3,$4::jsonb),
		($5,$2,'core.change.v1',$6,$7::jsonb),
		($8,$2,'outbox.probe',$2,'{}'::jsonb)`,
		evtFail, projID, docID, string(pFail), evtPerm, spaceID, string(pPerm), evtProbe)

	cfg := testConfig()
	cfg.OutboxBatchSize = 20
	cfg.SearchCoalesceWindow = 0
	w := New(pool, cfg, NewLogger("error"), map[string]Handler{
		ProbeEventType: ProbeHandler(NewLogger("error")),
	}).WithBatchHandler(CoreChangeEventType, RouteCoreChangeBatchWithChunks(
		nil, adminBatch, ReaderSearchProjectionHandler(pool, engine, NewLogger("error")), nil, nil,
	))
	if _, err := w.ProcessBatch(ctx); err != nil {
		t.Fatalf("ProcessBatch returned unexpected infrastructure error: %v", err)
	}

	checkEvent := func(id string, wantProcessed bool, wantAttempts int) {
		t.Helper()
		var processed bool
		var attempts int
		if err := pool.QueryRow(ctx, `SELECT processed_at IS NOT NULL, attempts FROM outbox_events WHERE id=$1`, id).
			Scan(&processed, &attempts); err != nil {
			t.Fatal(err)
		}
		if processed != wantProcessed || attempts != wantAttempts {
			t.Fatalf("event %s state=(processed=%v, attempts=%d), want (%v, %d)", id, processed, attempts, wantProcessed, wantAttempts)
		}
	}
	checkEvent(evtProbe, true, 0)
	checkEvent(evtPerm, true, 0)
	checkEvent(evtFail, false, 1)
	if stub.readerPostCount.Load() != 0 {
		t.Fatalf("reader index must remain untouched, got %d writes", stub.readerPostCount.Load())
	}
}

func TestP8T031AdminChunkDelayQuietWindowMaxDelayCacheAndFaultIsolation(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()

	var embedCalls atomic.Int32
	var embedInputs atomic.Int32
	var force503 atomic.Bool
	var onEmbedCall func()
	var embedHookMu sync.Mutex

	embedSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/embeddings" {
			http.NotFound(w, r)
			return
		}
		embedHookMu.Lock()
		cb := onEmbedCall
		embedHookMu.Unlock()
		if cb != nil {
			cb()
		}
		if force503.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"message":"embedding down"}}`))
			return
		}
		embedCalls.Add(1)
		raw, _ := io.ReadAll(r.Body)
		var req struct {
			Model string   `json:"model"`
			Input []string `json:"input"`
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		embedInputs.Add(int32(len(req.Input)))
		data := make([]map[string]any, len(req.Input))
		for i := range req.Input {
			vec := make([]float32, 384)
			vec[0] = float32(i+1) * 0.2
			data[i] = map[string]any{"index": i, "embedding": vec}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": req.Model,
			"data":  data,
			"usage": map[string]any{"prompt_tokens": len(req.Input) * 4, "total_tokens": len(req.Input) * 4},
		})
	}))
	defer embedSrv.Close()

	stub := newP8T031StubMeili()
	defer stub.server.Close()
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: stub.server.URL, APIKey: "mock"})
	if err != nil {
		t.Fatal(err)
	}

	prefix := fmt.Sprintf("p8t031ck-%d", time.Now().UnixNano())
	orgID, projID, spaceID, docID := prefix+"-org", prefix+"-proj", prefix+"-spc", prefix+"-doc"
	orgNoAI, projNoAI := prefix+"-noai-org", prefix+"-noai-proj"
	secretKey := []byte("0123456789abcdef0123456789abcdef")
	cleanupProjectOutboxAndContent(t, pool, orgID, projID)
	cleanupProjectOutboxAndContent(t, pool, orgNoAI, projNoAI)

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2),($3,$4)`, orgID, prefix, orgNoAI, orgNoAI)
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1'),($4,$5,$6,'en','pm2')`,
		projID, orgID, prefix, projNoAI, orgNoAI, projNoAI)
	mustExec(`INSERT INTO spaces(id,project_id,name) VALUES($1,$2,'Main')`, spaceID, projID)
	mustExec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,$2,$3,'dm1')`, docID, projID, spaceID)
	mustExec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, docID)

	twoSectionBody := func(p1, p2 string) string {
		b, _ := json.Marshal(map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Sec One"}}},
				map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": p1}}},
				map[string]any{"type": "heading", "id": "h2", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Sec Two"}}},
				map[string]any{"type": "paragraph", "id": "p2", "content": []any{map[string]any{"type": "text", "text": p2}}},
			},
		})
		return string(b)
	}
	mustExec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,'en','wc1','Chunk Doc','Public',$2::jsonb)`,
		docID, twoSectionBody("Stable paragraph one.", "Initial paragraph two."))

	sealed, _ := ai.SealSecret(secretKey, "mock-key")
	embedCfgJSON, _ := json.Marshal(map[string]any{
		"providerType": "openai_compatible",
		"baseUrl":      embedSrv.URL + "/v1",
		"model":        "mock-embed-384",
		"dimensions":   384,
	})
	mustExec(`INSERT INTO organization_ai_settings(organization_id,enabled,embedding_config,embedding_api_key_encrypted,metadata_version) VALUES($1,true,$2::jsonb,$3,'o1')`,
		orgID, string(embedCfgJSON), []byte(sealed))

	cfg := ChunkProjectionConfig{
		EnvAI: ai.EnvConfig{
			AllowLoopback:  true,
			RequestTimeout: 5 * time.Second,
			ProbeTimeout:   5 * time.Second,
		},
		SecretKey:    secretKey,
		RetryBackoff: 30 * time.Millisecond,
		MaxAttempts:  3,
		PollInterval: 10 * time.Millisecond,
		QuietWindow:  350 * time.Millisecond,
		MaxDelay:     600 * time.Millisecond,
		BatchSize:    8,
		Logger:       NewLogger("error"),
	}

	en := "en"
	enqueuer := AdminChunkDelayEnqueuer(pool, cfg)

	// Sub-test E: Organization without AI enabled produces zero queue rows.
	if errs := enqueuer(ctx, []Event{{
		ID: prefix + "-noai-evt", ProjectID: projNoAI, Type: CoreChangeEventType, AggregateID: "doc-noai",
		Payload: makeCoreChangePayload(prefix+"-noai-evt", projNoAI, "document_working_copy", "doc-noai", &en, "draft-save"),
	}}); len(errs) != 0 {
		t.Fatalf("no-ai enqueue failed: %v", errs)
	}
	var noAICount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM admin_chunk_projection_queue WHERE project_id=$1`, projNoAI).Scan(&noAICount); err != nil {
		t.Fatal(err)
	}
	if noAICount != 0 {
		t.Fatalf("expected 0 queue rows for AI-disabled org, got %d", noAICount)
	}

	// Sub-test A: 8 rapid draft-saves coalesce into 1 queue row, deferred during quiet window,
	// then flush once on quiet expiry; second edit only embeds changed chunk via cache.
	for i := 1; i <= 8; i++ {
		eid := fmt.Sprintf("%s-q-%02d", prefix, i)
		if errs := enqueuer(ctx, []Event{{
			ID: eid, ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
			Payload: makeCoreChangePayload(eid, projID, "document_working_copy", docID, &en, "draft-save"),
		}}); len(errs) != 0 {
			t.Fatalf("enqueue %d failed: %v", i, errs)
		}
	}
	var queueCount int
	var dirtyVer int64
	if err := pool.QueryRow(ctx, `SELECT count(*), coalesce(max(dirty_version),0) FROM admin_chunk_projection_queue WHERE project_id=$1`, projID).
		Scan(&queueCount, &dirtyVer); err != nil {
		t.Fatal(err)
	}
	if queueCount != 1 || dirtyVer != 8 {
		t.Fatalf("expected 1 coalesced queue row with dirty_version=8, got count=%d dirtyVer=%d", queueCount, dirtyVer)
	}
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 0 || embedCalls.Load() != 0 {
		t.Fatalf("expected 0 processed/0 embeds during quiet window, got processed=%d embedCalls=%d", got, embedCalls.Load())
	}

	time.Sleep(390 * time.Millisecond)
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 1 {
		t.Fatalf("expected 1 queue item processed after quiet window, got %d", got)
	}
	if embedCalls.Load() != 1 || embedInputs.Load() != 2 {
		t.Fatalf("expected 1 embedding call with 2 inputs, got calls=%d inputs=%d", embedCalls.Load(), embedInputs.Load())
	}

	// Modify only Section Two: Section One hits ai_chunk_embedding_cache -> only 1 new input!
	mustExec(`UPDATE document_working_copies SET version='wc2', body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
		docID, twoSectionBody("Stable paragraph one.", "Updated paragraph two!"))
	if errs := enqueuer(ctx, []Event{{
		ID: prefix + "-q-09", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
		Payload: makeCoreChangePayload(prefix+"-q-09", projID, "document_working_copy", docID, &en, "draft-save"),
	}}); len(errs) != 0 {
		t.Fatalf("enqueue partial edit failed: %v", errs)
	}
	time.Sleep(390 * time.Millisecond)
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 1 {
		t.Fatalf("expected 1 item on partial edit, got %d", got)
	}
	if embedCalls.Load() != 2 || embedInputs.Load() != 3 {
		t.Fatalf("expected incremental cache hit (calls=2, total inputs=3), got calls=%d inputs=%d", embedCalls.Load(), embedInputs.Load())
	}

	// Sub-test B: Continuous editing resets quiet window until MaxDelay caps deferral.
	// QuietWindow=350ms, MaxDelay=600ms; 4 edits spaced 125ms apart (~375ms elapsed) leaves
	// quiet expiry ~725ms while MaxDelay=600ms has not yet arrived; then sleeping +280ms (~655ms
	// total) triggers MaxDelay strictly before quiet expiry (~725ms).
	for i := 0; i < 4; i++ {
		eid := fmt.Sprintf("%s-max-%02d", prefix, i)
		if errs := enqueuer(ctx, []Event{{
			ID: eid, ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
			Payload: makeCoreChangePayload(eid, projID, "document_working_copy", docID, &en, "draft-save"),
		}}); len(errs) != 0 {
			t.Fatalf("continuous enqueue %d failed: %v", i, errs)
		}
		if i < 3 {
			time.Sleep(125 * time.Millisecond)
		}
	}
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 0 {
		t.Fatalf("expected deferral before MaxDelay, got %d", got)
	}
	time.Sleep(290 * time.Millisecond)
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 1 {
		t.Fatalf("expected MaxDelay to prevent starvation and fire after 600ms, got %d", got)
	}

	// Sub-test C: New draft-save arriving while Embedding HTTP call is in-flight bumps
	// dirty_version so the queue row is NOT deleted on completion (zero lost updates).
	mustExec(`UPDATE document_working_copies SET version='wc3', body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
		docID, twoSectionBody("In-flight text v3.", "Updated paragraph two!"))
	if errs := enqueuer(ctx, []Event{{
		ID: prefix + "-inf-1", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
		Payload: makeCoreChangePayload(prefix+"-inf-1", projID, "document_working_copy", docID, &en, "draft-save"),
	}}); len(errs) != 0 {
		t.Fatal(errs)
	}
	time.Sleep(390 * time.Millisecond)
	var bumpInFlight atomic.Bool
	embedHookMu.Lock()
	onEmbedCall = func() {
		if bumpInFlight.CompareAndSwap(false, true) {
			_, _ = pool.Exec(ctx, `UPDATE document_working_copies SET version='wc4', body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
				docID, twoSectionBody("In-flight newer text v4.", "Updated paragraph two!"))
			enqueuer(ctx, []Event{{
				ID: prefix + "-inf-2", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
				Payload: makeCoreChangePayload(prefix+"-inf-2", projID, "document_working_copy", docID, &en, "draft-save"),
			}})
		}
	}
	embedHookMu.Unlock()
	ProcessDueAdminChunkQueue(ctx, pool, engine, cfg)
	embedHookMu.Lock()
	onEmbedCall = nil
	embedHookMu.Unlock()

	var retainedCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM admin_chunk_projection_queue WHERE project_id=$1`, projID).Scan(&retainedCount); err != nil {
		t.Fatal(err)
	}
	if retainedCount != 1 {
		t.Fatalf("expected queue row retained when concurrent edit bumped dirty_version, got %d", retainedCount)
	}
	time.Sleep(390 * time.Millisecond)
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 1 {
		t.Fatalf("expected follow-up drain for concurrent edit, got %d", got)
	}

	// Sub-test D: Upstream Embedding 503 stays strictly isolated in admin_chunk_projection_queue;
	// keyword search (docfabric_admin_v1) and publication builds on outbox_events complete unblocked.
	force503.Store(true)
	mustExec(`UPDATE document_working_copies SET version='wc5', body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
		docID, twoSectionBody("Keyword search needle during 503.", "Updated paragraph two!"))
	draftEvt := prefix + "-503-draft"
	buildEvt := prefix + "-503-build"
	pDraft := makeCoreChangePayload(draftEvt, projID, "document_working_copy", docID, &en, "draft-save")
	bPayload, _ := json.Marshal(map[string]any{
		"id": buildEvt, "eventType": CoreChangeEventType, "schemaVersion": 1,
		"projectId": projID, "actorId": "u1", "operation": "publication-build-create", "change": "created",
		"target":   map[string]any{"kind": "publication_build", "id": prefix + "-bld"},
		"versions": map[string]any{"metadataVersion": "bm1"},
	})
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES
		($1,$2,'core.change.v1',$3,$4::jsonb),
		($5,$2,'core.change.v1',$6,$7::jsonb)`,
		draftEvt, projID, docID, string(pDraft), buildEvt, prefix+"-bld", string(bPayload))

	var buildRan atomic.Bool
	wCfg := testConfig()
	wCfg.OutboxBatchSize = 10
	wCfg.SearchCoalesceWindow = 0
	w := New(pool, wCfg, NewLogger("error"), nil).WithBatchHandler(CoreChangeEventType, RouteCoreChangeBatchWithChunks(
		func(_ context.Context, ev Event) error {
			if ev.ID == buildEvt {
				buildRan.Store(true)
			}
			return nil
		},
		AdminSearchBatchProjectionHandler(pool, engine, NewLogger("error")),
		ReaderSearchProjectionHandler(pool, engine, NewLogger("error")),
		enqueuer,
		nil,
	))
	if _, err := w.ProcessBatch(ctx); err != nil {
		t.Fatalf("ProcessBatch failed during Embedding 503: %v", err)
	}
	if !buildRan.Load() {
		t.Fatal("publication build must run unblocked during Embedding 503")
	}
	var outboxPending int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox_events WHERE project_id=$1 AND processed_at IS NULL`, projID).Scan(&outboxPending); err != nil {
		t.Fatal(err)
	}
	if outboxPending != 0 {
		t.Fatalf("outbox_events must drain with 0 pending during Embedding 503, got %d", outboxPending)
	}
	stub.mu.Lock()
	adminDoc := stub.adminDocs[search.IndexKeyFormat(projID, docID, "en")]
	stub.mu.Unlock()
	if adminDoc == nil || !strings.Contains(fmt.Sprint(adminDoc["bodyText"]), "Keyword search needle during 503.") {
		t.Fatalf("admin keyword index must update despite Embedding 503: %+v", adminDoc)
	}

	time.Sleep(390 * time.Millisecond)
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 0 {
		t.Fatalf("expected 0 processed on 503 failure, got %d", got)
	}
	var errAttempts int
	var errText *string
	if err := pool.QueryRow(ctx, `SELECT attempts, last_error FROM admin_chunk_projection_queue WHERE project_id=$1 AND entity_id=$2`,
		projID, docID).Scan(&errAttempts, &errText); err != nil {
		t.Fatal(err)
	}
	if errAttempts != 1 || errText == nil || *errText == "" {
		t.Fatalf("expected isolated retry state (attempts=1, last_error non-empty), got attempts=%d err=%v", errAttempts, errText)
	}

	// Recover Embedding server and verify convergence.
	force503.Store(false)
	time.Sleep(60 * time.Millisecond)
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 1 {
		t.Fatalf("expected retry convergence after 503 recovery, got %d", got)
	}
	var remainingRows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM admin_chunk_projection_queue WHERE project_id=$1`, projID).Scan(&remainingRows); err != nil {
		t.Fatal(err)
	}
	if remainingRows != 0 {
		t.Fatalf("expected 0 queue rows after convergence, got %d", remainingRows)
	}
	stub.mu.Lock()
	chunkEntry := stub.adminChunks[search.AdminChunkIndexKeyFormat(projID, "document", docID, "en", 0)]
	stub.mu.Unlock()
	if chunkEntry == nil || !strings.Contains(fmt.Sprint(chunkEntry["bodyText"]), "Keyword search needle during 503.") {
		t.Fatalf("chunk index did not converge after recovery: %+v", chunkEntry)
	}

	// Sub-test F: Non-draft operation immediately bypasses/accelerates quiet window,
	// FAQ + API contracts flow through the queue, and cancelled ctx returns non-nil err on enqueuer.
	faqID := prefix + "-faq"
	apiID := prefix + "-api"
	mustExec(`INSERT INTO faqs(id,project_id,metadata_version) VALUES($1,$2,'fq1')`, faqID, projID)
	mustExec(`INSERT INTO faq_variants(faq_id,locale) VALUES($1,'en')`, faqID)
	mustExec(`INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES($1,'en','fw1','Delayed FAQ?','Public',$2::jsonb)`,
		faqID, twoSectionBody("FAQ paragraph one.", "FAQ paragraph two."))
	mustExec(`INSERT INTO api_definitions(id,project_id,slug,name,description,metadata_version) VALUES($1,$2,'billing','Billing API','Handles billing invoices','ap1')`,
		apiID, projID)

	// Queue a delayed draft-save first, then immediately send non-draft editorial-action (delayed=false).
	if errs := enqueuer(ctx, []Event{
		{
			ID: prefix + "-nondraft-1", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
			Payload: makeCoreChangePayload(prefix+"-nondraft-1", projID, "document_working_copy", docID, &en, "draft-save"),
		},
	}); len(errs) != 0 {
		t.Fatal(errs)
	}
	if errs := enqueuer(ctx, []Event{
		{
			ID: prefix + "-nondraft-2", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
			Payload: makeCoreChangePayload(prefix+"-nondraft-2", projID, "editorial_decision", docID, &en, "editorial-action"),
		},
		{
			ID: prefix + "-faq-create", ProjectID: projID, Type: CoreChangeEventType, AggregateID: faqID,
			Payload: makeCoreChangePayload(prefix+"-faq-create", projID, "faq", faqID, nil, "faq-create"),
		},
		{
			ID: prefix + "-api-create", ProjectID: projID, Type: CoreChangeEventType, AggregateID: apiID,
			Payload: makeCoreChangePayload(prefix+"-api-create", projID, "api_definition", apiID, nil, "api-definition-create"),
		},
	}); len(errs) != 0 {
		t.Fatal(errs)
	}
	if got := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg); got != 3 {
		t.Fatalf("expected all 3 immediate/non-draft items (doc, faq, api) processed right away, got %d", got)
	}
	stub.mu.Lock()
	faqChunk := stub.adminChunks[search.AdminChunkIndexKeyFormat(projID, "faq", faqID, "en", 0)]
	apiChunk := stub.adminChunks[search.AdminChunkIndexKeyFormat(projID, "api_contract", apiID, "und", 0)]
	stub.mu.Unlock()
	if faqChunk == nil || apiChunk == nil {
		t.Fatalf("expected FAQ and API chunks indexed via queue, got faq=%v api=%v", faqChunk != nil, apiChunk != nil)
	}

	cancelCtx, cancel := context.WithCancel(ctx)
	cancel()
	if errs := enqueuer(cancelCtx, []Event{{
		ID: prefix + "-cancel-evt", ProjectID: projID, Type: CoreChangeEventType, AggregateID: docID,
		Payload: makeCoreChangePayload(prefix+"-cancel-evt", projID, "document_working_copy", docID, &en, "draft-save"),
	}}); errs[prefix+"-cancel-evt"] == nil {
		t.Fatalf("expected AdminChunkDelayEnqueuer to propagate ctx cancellation error, got %v", errs)
	}
}

func sha256Hex(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
