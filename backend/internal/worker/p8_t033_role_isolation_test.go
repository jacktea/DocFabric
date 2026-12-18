package worker

import (
	"context"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

func TestP8T033OutboxFilterBipartitionAndIsolation(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t033bp-%d", time.Now().UnixNano())
	orgID, projID := prefix+"-org", prefix+"-proj"
	cleanupProjectOutboxAndContent(t, pool, orgID, projID)

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, prefix)
	mustExec(`INSERT INTO organization_ai_settings(organization_id,enabled,embedding_config,metadata_version) VALUES($1,true,'{}'::jsonb,'o1')`, orgID)
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1')`, projID, orgID, prefix)

	makeCreatedCorePayload := func(id, kind, op, change string) string {
		b, _ := json.Marshal(map[string]any{
			"id":            id,
			"eventType":     CoreChangeEventType,
			"schemaVersion": 1,
			"projectId":     projID,
			"operation":     op,
			"change":        change,
			"target":        map[string]any{"kind": kind, "id": prefix + "-agg"},
			"occurredAt":    time.Now().UTC().Format(time.RFC3339Nano),
		})
		return string(b)
	}

	en := "en"
	rows := []struct {
		id        string
		eventType string
		payload   string
		wantProj  bool
	}{
		{prefix + "-1-wc", CoreChangeEventType, string(makeCoreChangePayload(prefix+"-1-wc", projID, "document_working_copy", prefix+"-doc", &en, "draft-save")), true},
		{prefix + "-2-act", CoreChangeEventType, string(makeCoreChangePayload(prefix+"-2-act", projID, "publication_activation", prefix+"-act", nil, "publication-activate")), true},
		{prefix + "-3-probe", ProbeEventType, `{"smoke":true}`, true},
		{prefix + "-4-notify", NotificationEventType, `{"kind":"revision.submitted"}`, true},
		{prefix + "-5-build-other", CoreChangeEventType, makeCreatedCorePayload(prefix+"-5-build-other", "publication_build", "publication-build-update", "update"), true},
		{prefix + "-6-build", CoreChangeEventType, makeCreatedCorePayload(prefix+"-6-build", "publication_build", "publication-build-create", "created"), false},
		{prefix + "-7-ai", AIJobEventType, `{"jobId":"j1"}`, false},
		{prefix + "-8-xfer", TransferJobEventType, `{"jobId":"t1"}`, false},
	}

	for _, r := range rows {
		mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)`,
			r.id, projID, r.eventType, prefix+"-agg", r.payload)
	}

	projFilter := (RoleSet{Projection: true}).OutboxFilter()
	heavyFilter := (RoleSet{Publication: true, Transfer: true, AI: true, Webhook: true, Maintenance: true}).OutboxFilter()

	claimAll := func(filter OutboxClaimFilter) map[string]bool {
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		events, err := NewOutboxStore().ClaimBatchWithLeaseFiltered(ctx, tx, 5, 50, time.Minute, filter)
		if err != nil {
			t.Fatalf("ClaimBatchWithLeaseFiltered: %v", err)
		}
		got := make(map[string]bool)
		for _, ev := range events {
			if ev.ProjectID == projID {
				got[ev.ID] = true
			}
		}
		return got
	}

	gotProj := claimAll(projFilter)
	gotHeavy := claimAll(heavyFilter)

	for _, r := range rows {
		inProj := gotProj[r.id]
		inHeavy := gotHeavy[r.id]
		if inProj == inHeavy {
			t.Fatalf("event %s violated disjoint bipartition: inProj=%v inHeavy=%v", r.id, inProj, inHeavy)
		}
		if inProj != r.wantProj {
			t.Fatalf("event %s inProj=%v, want %v", r.id, inProj, r.wantProj)
		}
	}
}

func TestP8T033ProjectionAndHeavyWorkersIsolatedUnderSlowLoad(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t033iso-%d", time.Now().UnixNano())
	orgID, projID, spaceID := prefix+"-org", prefix+"-proj", prefix+"-spc"
	cleanupProjectOutboxAndContent(t, pool, orgID, projID)

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, prefix)
	mustExec(`INSERT INTO organization_ai_settings(organization_id,enabled,embedding_config,metadata_version) VALUES($1,true,'{}'::jsonb,'o1')`, orgID)
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO spaces(id,project_id,name) VALUES($1,$2,'Main')`, spaceID, projID)

	docIDs := []string{prefix + "-doc1", prefix + "-doc2", prefix + "-doc3"}
	for i, docID := range docIDs {
		mustExec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,$2,$3,'dm1')`, docID, projID, spaceID)
		mustExec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, docID)
		mustExec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,'en','wc1',$2,'Public',$3::jsonb)`,
			docID, fmt.Sprintf("Doc %d", i+1), makeKDocJSON(fmt.Sprintf("isolated draft body %d", i+1)))
	}

	buildEvtID := prefix + "-build-evt"
	buildPayload, _ := json.Marshal(map[string]any{
		"id":            buildEvtID,
		"eventType":     CoreChangeEventType,
		"schemaVersion": 1,
		"projectId":     projID,
		"operation":     "publication-build-create",
		"change":        "created",
		"target":        map[string]any{"kind": "publication_build", "id": prefix + "-bld"},
		"occurredAt":    time.Now().UTC().Format(time.RFC3339Nano),
	})
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)`,
		buildEvtID, projID, CoreChangeEventType, prefix+"-bld", string(buildPayload))

	stub := newP8T031StubMeili()
	defer stub.server.Close()
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: stub.server.URL, APIKey: "mock"})
	if err != nil {
		t.Fatal(err)
	}

	buildEntered := make(chan struct{})
	releaseBuild := make(chan struct{})
	var buildCalls atomic.Int32
	var projBuildCalls atomic.Int32

	heavyCfg := testConfig()
	heavyCfg.Roles = RoleSet{Publication: true, Transfer: true, AI: true, Webhook: true, Maintenance: true}
	heavyCfg.Concurrency = 1
	heavyCfg.OutboxBatchSize = 1
	heavyCfg.PollInterval = 25 * time.Millisecond
	heavyCfg.SearchCoalesceWindow = 0
	heavyCfg.ChunkQuietWindow = 10 * time.Second
	heavyCfg.ChunkMaxDelay = 30 * time.Second
	heavyCfg.WebhookEnabled = false
	heavyCfg.AnalyticsRetentionInterval = time.Hour
	heavyCfg.HistoryCleanupInterval = time.Hour
	heavyCfg.TransferCleanupInterval = time.Hour
	heavyCfg.WebhookCleanupInterval = time.Hour
	heavyCfg.ExpiryScanInterval = time.Hour
	heavyCfg.ShutdownWait = 5 * time.Second

	heavyRT := NewRuntime(pool, heavyCfg, RuntimeDeps{
		Engine: engine,
		Logger: NewLogger("error"),
		BuildHandlerOverride: func(ctx context.Context, _ Event) error {
			if buildCalls.Add(1) == 1 {
				close(buildEntered)
			}
			select {
			case <-releaseBuild:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		},
	})
	heavyRT.Start(ctx)
	t.Cleanup(func() {
		select {
		case <-releaseBuild:
		default:
			close(releaseBuild)
		}
		_ = heavyRT.Shutdown()
	})

	select {
	case <-buildEntered:
	case <-time.After(10 * time.Second):
		t.Fatal("timeout waiting for heavy worker to enter slow publication build")
	}

	// While heavy worker's outbox slot is completely blocked, seed fast search drafts and a transfer job.
	en := "en"
	draftEvtIDs := make([]string, len(docIDs))
	for i, docID := range docIDs {
		evtID := fmt.Sprintf("%s-wc-%d", prefix, i+1)
		draftEvtIDs[i] = evtID
		mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)`,
			evtID, projID, CoreChangeEventType, docID, string(makeCoreChangePayload(evtID, projID, "document_working_copy", docID, &en, "draft-save")))
	}
	xferEvtID := prefix + "-xfer-evt"
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)`,
		xferEvtID, projID, TransferJobEventType, prefix+"-xfer-job", fmt.Sprintf(`{"jobId":"%s-xfer-job"}`, prefix))

	projCfg := testConfig()
	projCfg.Roles = RoleSet{Projection: true}
	projCfg.Concurrency = 2
	projCfg.OutboxBatchSize = 16
	projCfg.PollInterval = 25 * time.Millisecond
	projCfg.SearchCoalesceWindow = 0
	projCfg.ChunkQuietWindow = 15 * time.Second
	projCfg.ChunkMaxDelay = 30 * time.Second
	projCfg.ShutdownWait = 5 * time.Second

	projRT := NewRuntime(pool, projCfg, RuntimeDeps{
		Engine: engine,
		Logger: NewLogger("error"),
		BuildHandlerOverride: func(context.Context, Event) error {
			projBuildCalls.Add(1)
			return nil
		},
	})
	projRT.Start(ctx)
	t.Cleanup(func() { _ = projRT.Shutdown() })

	deadline := time.Now().Add(10 * time.Second)
	for {
		var doneCount, queueCount int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox_events WHERE id = ANY($1::text[]) AND processed_at IS NOT NULL`, draftEvtIDs).Scan(&doneCount); err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM admin_chunk_projection_queue WHERE project_id = $1`, projID).Scan(&queueCount); err != nil {
			t.Fatal(err)
		}
		stub.mu.Lock()
		indexedCount := 0
		for _, docID := range docIDs {
			if stub.adminDocs[search.IndexKeyFormat(projID, docID, "en")] != nil {
				indexedCount++
			}
		}
		stub.mu.Unlock()
		if doneCount == len(docIDs) && queueCount == len(docIDs) && indexedCount == len(docIDs) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("projection worker stalled while heavy worker was blocked: done=%d queue=%d indexed=%d", doneCount, queueCount, indexedCount)
		}
		time.Sleep(25 * time.Millisecond)
	}

	// Verify heavy events remain untouched while heavy is blocked, and projection never touched build/transfer.
	for _, heavyEvtID := range []string{buildEvtID, xferEvtID} {
		var processed bool
		if err := pool.QueryRow(ctx, `SELECT processed_at IS NOT NULL FROM outbox_events WHERE id = $1`, heavyEvtID).Scan(&processed); err != nil {
			t.Fatal(err)
		}
		if processed {
			t.Fatalf("heavy event %s was unexpectedly processed while heavy worker was blocked", heavyEvtID)
		}
	}
	if projBuildCalls.Load() != 0 {
		t.Fatalf("projection worker invoked build handler %d times", projBuildCalls.Load())
	}

	// Release the slow build and confirm heavy completes both build and transfer events.
	close(releaseBuild)
	deadline = time.Now().Add(10 * time.Second)
	for {
		var processedCount int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox_events WHERE id = ANY($1::text[]) AND processed_at IS NOT NULL`,
			[]string{buildEvtID, xferEvtID}).Scan(&processedCount); err != nil {
			t.Fatal(err)
		}
		if processedCount == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("heavy worker failed to drain build and transfer events after unblock (processed=%d)", processedCount)
		}
		time.Sleep(25 * time.Millisecond)
	}
	if buildCalls.Load() != 1 {
		t.Fatalf("expected 1 heavy build execution, got %d", buildCalls.Load())
	}
}

func TestP8T033ReaderChunkDeferredHandoffAcrossSplitWorkers(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t033rc-%d", time.Now().UnixNano())
	orgID, projID := prefix+"-org", prefix+"-proj"
	userID, siteID, deactID := prefix+"-usr", prefix+"-site", prefix+"-deact"
	evtID := prefix + "-evt-deact"

	cleanupProjectOutboxAndContent(t, pool, orgID, projID)
	t.Cleanup(func() {
		tx, err := pool.Begin(context.Background())
		if err == nil {
			_, _ = tx.Exec(context.Background(), `SELECT set_config('docfabric.publication_delete_confirmed', 'true', true)`)
			_, _ = tx.Exec(context.Background(), `DELETE FROM site_deactivations WHERE id = $1`, deactID)
			_, _ = tx.Exec(context.Background(), `DELETE FROM sites WHERE id = $1`, siteID)
			_ = tx.Commit(context.Background())
		}
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, userID)
	})

	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("exec %s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO users(id,display_name) VALUES($1,'Reader Handoff User')`, userID)
	mustExec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, orgID, prefix)
	mustExec(`INSERT INTO organization_ai_settings(organization_id,enabled,embedding_config,metadata_version) VALUES($1,true,'{}'::jsonb,'o1')`, orgID)
	mustExec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','pm1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version,serving_state,organization_id,slug)
VALUES($1,$2,$3,'{}'::jsonb,'sm1','deactivated',$4,$5)`, siteID, projID, userID, orgID, prefix)

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO site_deactivations(id,site_id,project_id,deactivated_by,reason,metadata_version)
VALUES($1,$2,$3,$4,'p8-t033 handoff test','dm1')`, deactID, siteID, projID, userID); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatalf("insert site_deactivation: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	payload := makeCoreChangePayload(evtID, projID, "site_deactivation", deactID, nil, "site-deactivate")
	mustExec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES($1,$2,$3,$4,$5::jsonb)`,
		evtID, projID, CoreChangeEventType, deactID, string(payload))

	stub := newP8T031StubMeili()
	defer stub.server.Close()
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: stub.server.URL, APIKey: "mock"})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Projection worker processes the activation/deactivation event and enqueues
	// the reader chunk handoff into ai_chunk_projection_inbox with attempts=0.
	projCfg := testConfig()
	projCfg.Roles = RoleSet{Projection: true}
	projCfg.OutboxBatchSize = 10
	projCfg.SearchCoalesceWindow = 0
	projHandler := RouteCoreChangeBatchWithChunks(
		nil,
		AdminSearchBatchProjectionHandler(pool, engine, NewLogger("error")),
		ReaderSearchProjectionHandler(pool, engine, NewLogger("error")),
		AdminChunkDelayEnqueuer(pool, ChunkProjectionConfig{Logger: NewLogger("error")}),
		ReaderChunkDeferredEnqueuer(pool, NewLogger("error")),
	)
	projWorker := New(pool, projCfg, NewLogger("error"), map[string]Handler{
		ProbeEventType: ProbeHandler(NewLogger("error")),
	}).WithClaimFilter(projCfg.Roles.OutboxFilter()).WithBatchHandler(CoreChangeEventType, projHandler)

	if _, err := projWorker.ProcessBatch(ctx); err != nil {
		t.Fatalf("projection ProcessBatch failed: %v", err)
	}

	var attempts int
	var processedAt *time.Time
	if err := pool.QueryRow(ctx, `
		SELECT attempts, processed_at
		FROM ai_chunk_projection_inbox
		WHERE consumer = $1 AND event_id = $2`,
		search.ReaderChunkConsumer, evtID).Scan(&attempts, &processedAt); err != nil {
		t.Fatalf("expected deferred reader chunk inbox row, got %v", err)
	}
	if attempts != 0 || processedAt != nil {
		t.Fatalf("deferred handoff row = (attempts=%d, processed_at=%v), want (0, nil)", attempts, processedAt)
	}

	// 2. Heavy/AI worker drains the deferred inbox row via ProcessDueChunkRetries.
	chunkCfg := ChunkProjectionConfig{Logger: NewLogger("error"), MaxAttempts: 5, RetryBackoff: time.Second}
	processed := ProcessDueChunkRetries(
		ctx, pool,
		AdminChunkProjectionHandler(pool, engine, chunkCfg),
		ReaderChunkProjectionHandler(pool, engine, chunkCfg),
		time.Second, 5, NewLogger("error"),
	)
	if processed != 1 {
		t.Fatalf("ProcessDueChunkRetries processed = %d, want 1", processed)
	}
	if err := pool.QueryRow(ctx, `
		SELECT attempts, processed_at
		FROM ai_chunk_projection_inbox
		WHERE consumer = $1 AND event_id = $2`,
		search.ReaderChunkConsumer, evtID).Scan(&attempts, &processedAt); err != nil {
		t.Fatal(err)
	}
	if processedAt == nil {
		t.Fatalf("expected heavy worker to mark deferred reader chunk row processed (attempts=%d)", attempts)
	}
}

func TestP8T033NonOutboxRuntimeLifecycle(t *testing.T) {
	pool := requireDatabase(t)

	cfg := testConfig()
	cfg.Roles = RoleSet{Webhook: true}
	cfg.WebhookTimeout = 2 * time.Second
	cfg.WebhookCleanupInterval = time.Hour
	cfg.ExpiryScanInterval = time.Hour
	cfg.ShutdownWait = 5 * time.Second

	rt := NewRuntime(pool, cfg, RuntimeDeps{Logger: NewLogger("error")})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	rt.Start(ctx)
	select {
	case <-rt.OutboxDone():
	case <-time.After(2 * time.Second):
		t.Fatal("non-outbox role Runtime.OutboxDone must close immediately")
	}
	if err := rt.Shutdown(); err != nil {
		t.Fatalf("non-outbox Runtime.Shutdown failed: %v", err)
	}
}
