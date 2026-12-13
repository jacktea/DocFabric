package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

func TestRouteCoreChangeWithChunksNonBlocking(t *testing.T) {
	calledAdmin := false
	calledChunk := false
	route := RouteCoreChangeWithChunks(
		func(context.Context, Event) error { return nil },
		func(context.Context, Event) error { calledAdmin = true; return nil },
		func(context.Context, Event) error { return nil },
		NonBlockingChunkConsumer(nil, search.AdminChunkConsumer, ChunkProjectionConfig{}, func(context.Context, Event) error {
			calledChunk = true
			return errors.New("embedding unavailable")
		}),
		nil,
	)
	if err := route(context.Background(), Event{ID: "evt-1", Type: "core.change.v1"}); err != nil {
		t.Fatalf("non-blocking chunk failure must not block route: %v", err)
	}
	if !calledAdmin || !calledChunk {
		t.Fatalf("expected both admin and chunk handlers to run (admin=%v chunk=%v)", calledAdmin, calledChunk)
	}
}

func TestChunkProjectionDeduplicatesCacheAndSkipsUnconfigured(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()

	var embedCalls atomic.Int32
	var embedInputsCount atomic.Int32
	var force503 atomic.Bool
	embedSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/embeddings" {
			http.NotFound(w, r)
			return
		}
		if force503.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"message":"unavailable"}}`))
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
		embedInputsCount.Add(int32(len(req.Input)))
		data := make([]map[string]any, len(req.Input))
		for i := range req.Input {
			vec := make([]float32, 384)
			vec[0] = float32(i+1) * 0.1
			vec[1] = 0.5
			data[i] = map[string]any{"index": i, "embedding": vec}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": req.Model,
			"data":  data,
			"usage": map[string]any{"prompt_tokens": len(req.Input) * 5, "total_tokens": len(req.Input) * 5},
		})
	}))
	defer embedSrv.Close()

	// Lightweight in-memory mock Meilisearch endpoint for Go DB tests.
	var meiliMu sync.Mutex
	meiliDocs := map[string]map[string]any{}
	var taskSeq atomic.Int64
	meiliSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasPrefix(r.URL.Path, "/tasks/") && r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "succeeded"})
			return
		}
		if r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents" && r.Method == http.MethodPost {
			var docs []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&docs)
			meiliMu.Lock()
			for _, d := range docs {
				if id, ok := d["indexId"].(string); ok {
					meiliDocs[id] = d
				}
			}
			meiliMu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
			return
		}
		if r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents/delete" && r.Method == http.MethodPost {
			var body struct {
				Filter string `json:"filter"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			meiliMu.Lock()
			for id, d := range meiliDocs {
				if eid, _ := d["entityId"].(string); eid != "" && strings.Contains(body.Filter, fmt.Sprintf("%q", eid)) {
					delete(meiliDocs, id)
				}
			}
			meiliMu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
			return
		}
		if r.URL.Path == "/indexes/"+search.AdminChunkIndexUID+"/documents" && r.Method == http.MethodGet {
			meiliMu.Lock()
			results := make([]map[string]any, 0, len(meiliDocs))
			for _, d := range meiliDocs {
				results = append(results, map[string]any{"chunkKey": d["chunkKey"], "indexId": d["indexId"]})
			}
			meiliMu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"results": results, "total": len(results)})
			return
		}
		if strings.HasPrefix(r.URL.Path, "/indexes/"+search.AdminChunkIndexUID+"/documents/") && r.Method == http.MethodDelete {
			id := strings.TrimPrefix(r.URL.Path, "/indexes/"+search.AdminChunkIndexUID+"/documents/")
			meiliMu.Lock()
			delete(meiliDocs, id)
			meiliMu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
			return
		}
		if r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch {
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq.Add(1)})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{})
	}))
	defer meiliSrv.Close()

	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: meiliSrv.URL, APIKey: "mock-meili"})
	if err != nil {
		t.Fatal(err)
	}

	prefix := fmt.Sprintf("chunktest-%d", time.Now().UnixNano())
	orgID := prefix + "-org"
	userID := prefix + "-usr"
	projID := prefix + "-proj"
	spaceID := prefix + "-spc"
	docID := prefix + "-doc"
	secretKey := []byte("0123456789abcdef0123456789abcdef")

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE outbox_events SET processed_at = COALESCE(processed_at, clock_timestamp()) WHERE project_id = $1 AND event_type = 'core.change.v1'`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_chunk_projection_inbox WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_chunk_embedding_cache WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id = $1 AND event_type <> 'core.change.v1'`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_usage_events WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM space_nodes WHERE space_id = $1`, spaceID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_working_copies WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_variants WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM documents WHERE id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM spaces WHERE id = $1`, spaceID)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM organization_ai_settings WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, userID)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id = $1`, orgID)
	})

	mustExec := func(q string, args ...any) {
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}

	mustExec(`INSERT INTO organizations (id, name) VALUES ($1, $2)`, orgID, prefix)
	mustExec(`INSERT INTO users (id, display_name) VALUES ($1, 'Tester')`, userID)
	mustExec(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version) VALUES ($1, $2, $3, 'en', 'pm1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO spaces (id, project_id, name) VALUES ($1, $2, 'Main')`, spaceID, projID)
	mustExec(`INSERT INTO documents (id, project_id, space_id, metadata_version) VALUES ($1, $2, $3, 'dm1')`, docID, projID, spaceID)
	mustExec(`INSERT INTO document_variants (document_id, locale) VALUES ($1, 'en')`, docID)

	bodyV1 := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"Section One"}]},
		{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Unchanged paragraph one."}]},
		{"type":"heading","id":"h2","attrs":{"level":1},"content":[{"type":"text","text":"Section Two"}]},
		{"type":"paragraph","id":"p2","content":[{"type":"text","text":"Initial paragraph two."}]}
	]}`
	mustExec(`INSERT INTO document_working_copies (document_id, locale, version, title, audience, body) VALUES ($1, 'en', 'wc1', 'Doc Title', 'Public', $2::jsonb)`, docID, bodyV1)

	cfg := ChunkProjectionConfig{
		EnvAI: ai.EnvConfig{
			AllowLoopback:  true,
			RequestTimeout: 5 * time.Second,
			ProbeTimeout:   5 * time.Second,
		},
		SecretKey:    secretKey,
		RetryBackoff: 10 * time.Millisecond,
		MaxAttempts:  3,
		PollInterval: 10 * time.Millisecond,
		Logger:       slog.Default(),
	}

	// 1. Unconfigured organization gracefully skips without calling Embedding or Meilisearch.
	_, _, skipped, err := ReconcileAdminProjectChunks(ctx, pool, engine, cfg, projID)
	if err != nil || !skipped {
		t.Fatalf("expected graceful skip when embedding unconfigured, got skipped=%v err=%v", skipped, err)
	}
	if embedCalls.Load() != 0 {
		t.Fatalf("expected 0 embedding calls when unconfigured, got %d", embedCalls.Load())
	}

	// 2. Enable organization embedding (384 dims) and rebuild: 2 chunks embedded.
	sealed, _ := ai.SealSecret(secretKey, "mock-embed-key")
	embedCfgJSON, _ := json.Marshal(map[string]any{
		"providerType": "openai_compatible",
		"baseUrl":      embedSrv.URL + "/v1",
		"model":        "mock-embed-384",
		"dimensions":   384,
	})
	mustExec(`INSERT INTO organization_ai_settings (organization_id, enabled, embedding_config, embedding_api_key_encrypted, metadata_version) VALUES ($1, true, $2::jsonb, $3, 'o1')`,
		orgID, string(embedCfgJSON), []byte(sealed))

	written, deleted, skipped, err := ReconcileAdminProjectChunks(ctx, pool, engine, cfg, projID)
	if err != nil || skipped || len(written) != 2 || len(deleted) != 0 {
		t.Fatalf("first rebuild: written=%d deleted=%d skipped=%v err=%v", len(written), len(deleted), skipped, err)
	}
	if embedInputsCount.Load() != 2 {
		t.Fatalf("expected 2 embedded inputs on initial rebuild, got %d", embedInputsCount.Load())
	}

	// 3. Edit only Section Two and process via Outbox handler: Section One hits cache -> only 1 new embedding!
	bodyV2 := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"Section One"}]},
		{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Unchanged paragraph one."}]},
		{"type":"heading","id":"h2","attrs":{"level":1},"content":[{"type":"text","text":"Section Two"}]},
		{"type":"paragraph","id":"p2","content":[{"type":"text","text":"Updated paragraph two!"}]}
	]}`
	mustExec(`UPDATE document_working_copies SET version='wc2', body=$2::jsonb WHERE document_id=$1 AND locale='en'`, docID, bodyV2)
	evtPayload, _ := json.Marshal(map[string]any{
		"id":            prefix + "-evt1",
		"eventType":     "core.change.v1",
		"schemaVersion": 1,
		"projectId":     projID,
		"operation":     "draft-save",
		"change":        "update",
		"target":        map[string]any{"kind": "document_working_copy", "id": docID, "locale": "en"},
		"occurredAt":    time.Now().UTC().Format(time.RFC3339Nano),
	})
	mustExec(`INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload) VALUES ($1, $2, 'core.change.v1', $3, $4::jsonb)`,
		prefix+"-evt1", projID, docID, string(evtPayload))

	handler := AdminChunkProjectionHandler(pool, engine, cfg)
	if err := handler(ctx, Event{
		ID:          prefix + "-evt1",
		ProjectID:   projID,
		Type:        "core.change.v1",
		AggregateID: docID,
		Payload:     evtPayload,
	}); err != nil {
		t.Fatalf("admin chunk handler failed: %v", err)
	}
	if embedInputsCount.Load() != 3 {
		t.Fatalf("expected exactly 1 incremental embedding (total 3), got %d", embedInputsCount.Load())
	}

	// 4. Non-blocking retry on 503 then recovery via ProcessDueChunkRetries.
	bodyV3 := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"Section One"}]},
		{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Brand new section one text."}]}
	]}`
	mustExec(`UPDATE document_working_copies SET version='wc3', body=$2::jsonb WHERE document_id=$1 AND locale='en'`, docID, bodyV3)
	evt2Payload, _ := json.Marshal(map[string]any{
		"id":            prefix + "-evt2",
		"eventType":     "core.change.v1",
		"schemaVersion": 1,
		"projectId":     projID,
		"operation":     "draft-save",
		"change":        "update",
		"target":        map[string]any{"kind": "document_working_copy", "id": docID, "locale": "en"},
		"occurredAt":    time.Now().UTC().Format(time.RFC3339Nano),
	})
	mustExec(`INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload) VALUES ($1, $2, 'core.change.v1', $3, $4::jsonb)`,
		prefix+"-evt2", projID, docID, string(evt2Payload))

	force503.Store(true)
	nbHandler := NonBlockingChunkConsumer(pool, search.AdminChunkConsumer, cfg, handler)
	if err := nbHandler(ctx, Event{
		ID:          prefix + "-evt2",
		ProjectID:   projID,
		Type:        "core.change.v1",
		AggregateID: docID,
		Payload:     evt2Payload,
	}); err != nil {
		t.Fatalf("non-blocking chunk consumer must return nil on 503: %v", err)
	}
	var processedAt *time.Time
	var attempts int
	if err := pool.QueryRow(ctx, `SELECT attempts, processed_at FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2`,
		search.AdminChunkConsumer, prefix+"-evt2").Scan(&attempts, &processedAt); err != nil {
		t.Fatalf("query chunk inbox: %v", err)
	}
	if attempts != 1 || processedAt != nil {
		t.Fatalf("expected attempts=1 and processed_at=nil, got attempts=%d processedAt=%v", attempts, processedAt)
	}

	force503.Store(false)
	time.Sleep(25 * time.Millisecond)
	retried := ProcessDueChunkRetries(ctx, pool, handler, ReaderChunkProjectionHandler(pool, engine, cfg), 10*time.Millisecond, 3, slog.Default())
	if retried < 1 {
		t.Fatalf("expected retry processor to handle deferred event, got %d", retried)
	}
	if err := pool.QueryRow(ctx, `SELECT processed_at FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2`,
		search.AdminChunkConsumer, prefix+"-evt2").Scan(&processedAt); err != nil || processedAt == nil {
		t.Fatalf("expected processed_at set after recovery, got %v err=%v", processedAt, err)
	}

	// 5. Soft-delete removes document from chunk index.
	mustExec(`UPDATE documents SET deleted_at = clock_timestamp(), deleted_by = $2 WHERE id = $1`, docID, userID)
	evt3Payload, _ := json.Marshal(map[string]any{
		"id":            prefix + "-evt3",
		"eventType":     "core.change.v1",
		"schemaVersion": 1,
		"projectId":     projID,
		"operation":     "document-delete",
		"change":        "delete",
		"target":        map[string]any{"kind": "document", "id": docID},
		"occurredAt":    time.Now().UTC().Format(time.RFC3339Nano),
	})
	if err := handler(ctx, Event{
		ID:          prefix + "-evt3",
		ProjectID:   projID,
		Type:        "core.change.v1",
		AggregateID: docID,
		Payload:     evt3Payload,
	}); err != nil {
		t.Fatalf("soft-delete chunk handler failed: %v", err)
	}
	meiliMu.Lock()
	remaining := len(meiliDocs)
	meiliMu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected 0 chunks remaining after soft-delete, got %d", remaining)
	}
}

// TestProcessDueChunkRetriesFencedAndShutdownReleasesLease verifies attempt
// fencing prevents a stale worker from overwriting a newer owner's retry row
// and graceful shutdown releases claimed retry leases back to the queue.
func TestProcessDueChunkRetriesFencedAndShutdownReleasesLease(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t028cr%d", time.Now().UnixNano())
	orgID, projID := prefix+"-org", prefix+"-proj"
	evtFence, evtShut := prefix+"-evt-fence", prefix+"-evt-shut"
	cleanup := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM ai_chunk_projection_inbox WHERE project_id=$1`, projID)
		_, _ = pool.Exec(ctx, `UPDATE outbox_events SET processed_at=COALESCE(processed_at,clock_timestamp()) WHERE project_id=$1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id=$1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, orgID)
	}
	cleanup()
	t.Cleanup(cleanup)

	if _, err := pool.Exec(ctx, `INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, orgID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','cr1')`, projID, orgID, projID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,processed_at) VALUES($1,$2,'core.change.v1',$3,'{}'::jsonb,clock_timestamp()),($4,$2,'core.change.v1',$3,'{}'::jsonb,clock_timestamp())`,
		evtFence, projID, projID, evtShut); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,attempts,available_at)
VALUES ($1,$2,$3,1,clock_timestamp() - interval '1 minute')`,
		search.AdminChunkConsumer, evtFence, projID); err != nil {
		t.Fatal(err)
	}

	// Simulate lease takeover while old handler runs: attempts bumps from 2 -> 3.
	fencedHandler := func(hCtx context.Context, event Event) error {
		if _, e := pool.Exec(hCtx, `UPDATE ai_chunk_projection_inbox SET attempts=3,last_error='taken over',available_at=clock_timestamp() + interval '1 hour' WHERE consumer=$1 AND event_id=$2`,
			search.AdminChunkConsumer, event.ID); e != nil {
			return e
		}
		return fmt.Errorf("old owner failed")
	}
	ProcessDueChunkRetries(ctx, pool, fencedHandler, nil, 10*time.Millisecond, 5, slog.Default())
	var attempts int
	var lastErr string
	if err := pool.QueryRow(ctx, `SELECT attempts, last_error FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2`,
		search.AdminChunkConsumer, evtFence).Scan(&attempts, &lastErr); err != nil {
		t.Fatal(err)
	}
	if attempts != 3 || lastErr != "taken over" {
		t.Fatalf("fenced retry row was overwritten: attempts=%d lastErr=%q", attempts, lastErr)
	}

	// Shutdown lease release: 2 due items, cancel ctx during the first item; the
	// second claimed item must have its lease released (attempts restored and due now).
	_, _ = pool.Exec(ctx, `DELETE FROM ai_chunk_projection_inbox WHERE project_id=$1`, projID)
	if _, err := pool.Exec(ctx, `INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,attempts,available_at)
VALUES ($1,$2,$4,0,clock_timestamp() - interval '2 minutes'),($1,$3,$4,0,clock_timestamp() - interval '1 minute')`,
		search.AdminChunkConsumer, evtFence, evtShut, projID); err != nil {
		t.Fatal(err)
	}
	shutCtx, cancelShut := context.WithCancel(ctx)
	shutHandler := func(_ context.Context, _ Event) error {
		cancelShut()
		return context.Canceled
	}
	ProcessDueChunkRetries(shutCtx, pool, shutHandler, nil, 10*time.Millisecond, 5, slog.Default())
	var shutAttempts int
	var shutDue bool
	if err := pool.QueryRow(ctx, `SELECT attempts, (available_at <= clock_timestamp()) FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2`,
		search.AdminChunkConsumer, evtShut).Scan(&shutAttempts, &shutDue); err != nil {
		t.Fatal(err)
	}
	if shutAttempts != 0 || !shutDue {
		t.Fatalf("shutdown did not release second item's lease: attempts=%d due=%v", shutAttempts, shutDue)
	}
}
