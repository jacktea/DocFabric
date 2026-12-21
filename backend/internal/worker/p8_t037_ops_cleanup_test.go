package worker

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestHistoryCleanupPreservesAuditedOutbox(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t037-hc-%d", time.Now().UnixNano())
	user, org, project := prefix+"-u", prefix+"-o", prefix+"-p"
	eventPaired, eventPlain := prefix+"-evt-audited", prefix+"-evt-plain"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if err := pool.QueryRow(ctx, sql, args...).Scan(&value); err != nil {
			t.Fatalf("scalar %s: %v", sql, err)
		}
		return value
	}
	exec(`INSERT INTO users(id,display_name) VALUES($1,$2)`, user, user)
	exec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, org, org)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','hc1')`,
		project, org, project)

	old := time.Now().UTC().AddDate(0, 0, -40)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
VALUES($1,$2,'core.change.v1',$2,'{}'::jsonb,$3,$3)`, eventPaired, project, old)
	exec(`INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
VALUES($1,$2,$3,'draft-save','mutation-old',$4)`, eventPaired, project, user, old)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
VALUES($1,$2,'outbox.probe',$2,'{}'::jsonb,$3,$3)`, eventPlain, project, old)

	report, err := CleanupHistory(ctx, pool, time.Now().UTC(), 30)
	if err != nil {
		t.Fatalf("CleanupHistory: %v (report=%+v)", err, report)
	}
	if got := scalar(`SELECT count(*)::text FROM outbox_events WHERE id=$1`, eventPaired); got != "1" {
		t.Fatalf("audited processed outbox row was deleted or missing: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM core_change_audit WHERE event_id=$1`, eventPaired); got != "1" {
		t.Fatalf("core_change_audit row missing: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM outbox_events WHERE id=$1`, eventPlain); got != "0" {
		t.Fatalf("unaudited expired processed outbox row survived cleanup: %s", got)
	}
}

func TestOutboxClaimsSkipDiscardedEvents(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t037-skip-%d", time.Now().UnixNano())
	org, project := prefix+"-o", prefix+"-p"
	discardedID, liveID := prefix+"-discarded", prefix+"-live"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, org, org)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','v1')`,
		project, org, project)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id=$1`, project)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, project)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, org)
	})
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,available_at,discarded_at,discard_reason)
VALUES($1,$2,'outbox.probe',$2,'{}'::jsonb,clock_timestamp()-interval '1 minute',clock_timestamp(),'closed')`,
		discardedID, project)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,available_at)
VALUES($1,$2,'outbox.probe',$2,'{}'::jsonb,clock_timestamp()-interval '1 minute')`, liveID, project)

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	claimed, err := NewOutboxStore().ClaimNextFiltered(ctx, tx, 5, OutboxClaimFilter{})
	if err != nil {
		t.Fatalf("ClaimNextFiltered: %v", err)
	}
	if claimed == nil || claimed.ID != liveID {
		t.Fatalf("ClaimNextFiltered = %+v, want live %s", claimed, liveID)
	}
	_ = tx.Rollback(ctx)

	tx, err = pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	events, err := NewOutboxStore().ClaimBatchWithLeaseFiltered(ctx, tx, 5, 10, time.Minute, OutboxClaimFilter{})
	if err != nil {
		t.Fatalf("ClaimBatchWithLeaseFiltered: %v", err)
	}
	if len(events) != 1 || events[0].ID != liveID {
		t.Fatalf("ClaimBatchWithLeaseFiltered = %+v, want only live %s", events, liveID)
	}
}

func TestOutboxUpdatesSkipDiscardedEvents(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := fmt.Sprintf("p8t037-upd-%d", time.Now().UnixNano())
	org, project := prefix+"-o", prefix+"-p"
	discardedID, liveID := prefix+"-discarded", prefix+"-live"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, org, org)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','v1')`,
		project, org, project)
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id=$1`, project)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, project)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, org)
	})
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,available_at,discarded_at,discard_reason)
VALUES($1,$2,'outbox.probe',$2,'{}'::jsonb,clock_timestamp()-interval '1 minute',clock_timestamp(),'closed')`,
		discardedID, project)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,available_at)
VALUES($1,$2,'outbox.probe',$2,'{}'::jsonb,clock_timestamp()-interval '1 minute')`, liveID, project)

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	store := NewOutboxStore()

	if err := store.MarkProcessed(ctx, tx, discardedID); !errors.Is(err, errOutboxEventFenced) {
		t.Fatalf("MarkProcessed on discarded = %v, want errOutboxEventFenced", err)
	}
	if err := store.MarkFailed(ctx, tx, discardedID, "boom", time.Now().UTC()); !errors.Is(err, errOutboxEventFenced) {
		t.Fatalf("MarkFailed on discarded = %v, want errOutboxEventFenced", err)
	}
	_, updated, err := store.MarkFailedAfterIfPending(ctx, tx, discardedID, "boom", time.Second)
	if err != nil || updated {
		t.Fatalf("MarkFailedAfterIfPending on discarded = (updated=%v, err=%v), want (false, nil)", updated, err)
	}
	marked, err := store.MarkProcessedBatch(ctx, tx, []string{discardedID, liveID})
	if err != nil {
		t.Fatalf("MarkProcessedBatch: %v", err)
	}
	if len(marked) != 1 || marked[0] != liveID {
		t.Fatalf("MarkProcessedBatch marked = %v, want [%s]", marked, liveID)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("commit: %v", err)
	}
}
