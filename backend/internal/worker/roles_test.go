package worker

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestParseRolesPresetsAndCombinations(t *testing.T) {
	all, err := ParseRoles("")
	if err != nil {
		t.Fatalf("ParseRoles empty: %v", err)
	}
	if !all.IsAll() || !all.NeedsOutboxLoop() || !all.NeedsMeilisearch() || !all.NeedsStorage() || !all.UsesSessionAdvisoryLocks() {
		t.Fatalf("empty roles should expand to all: %+v", all)
	}
	if !reflect.DeepEqual(all.Strings(), []string{"all"}) {
		t.Fatalf("all.Strings() = %v, want [all]", all.Strings())
	}

	proj, err := ParseRoles("PROJECTION")
	if err != nil {
		t.Fatalf("ParseRoles projection: %v", err)
	}
	if proj.IsAll() || !proj.Projection || proj.Publication || proj.Transfer || proj.AI || proj.Webhook || proj.Maintenance {
		t.Fatalf("unexpected projection RoleSet: %+v", proj)
	}
	if !proj.NeedsOutboxLoop() || !proj.NeedsMeilisearch() || proj.NeedsStorage() || proj.UsesSessionAdvisoryLocks() {
		t.Fatalf("unexpected projection helper flags: %+v", proj)
	}

	heavy, err := ParseRoles(" heavy ")
	if err != nil {
		t.Fatalf("ParseRoles heavy: %v", err)
	}
	if heavy.Projection || !heavy.Publication || !heavy.Transfer || !heavy.AI || !heavy.Webhook || !heavy.Maintenance {
		t.Fatalf("unexpected heavy RoleSet: %+v", heavy)
	}
	if !heavy.NeedsOutboxLoop() || !heavy.NeedsMeilisearch() || !heavy.NeedsStorage() || !heavy.UsesSessionAdvisoryLocks() {
		t.Fatalf("unexpected heavy helper flags: %+v", heavy)
	}

	combo, err := ParseRoles("transfer, webhook , ai,transfer")
	if err != nil {
		t.Fatalf("ParseRoles combo: %v", err)
	}
	if !reflect.DeepEqual(combo.Strings(), []string{"transfer", "ai", "webhook"}) {
		t.Fatalf("combo.Strings() = %v, want [transfer ai webhook]", combo.Strings())
	}
	if combo.UsesSessionAdvisoryLocks() {
		t.Fatalf("transfer+ai+webhook should not use session advisory locks")
	}

	webhookOnly, err := ParseRoles("webhook")
	if err != nil {
		t.Fatalf("ParseRoles webhook: %v", err)
	}
	if webhookOnly.NeedsOutboxLoop() || webhookOnly.NeedsMeilisearch() || webhookOnly.NeedsStorage() || webhookOnly.UsesSessionAdvisoryLocks() {
		t.Fatalf("webhook-only flags wrong: %+v", webhookOnly)
	}

	for _, bad := range []string{",", "projection,bogus", "worker"} {
		if _, err := ParseRoles(bad); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_WORKER_ROLES") {
			t.Fatalf("ParseRoles(%q) must fail naming DOCFABRIC_WORKER_ROLES, got %v", bad, err)
		}
	}
}

func TestOutboxClaimFilterSQLPredicate(t *testing.T) {
	if pred := (OutboxClaimFilter{}).SQLPredicate(); pred != "" {
		t.Fatalf("zero-value filter predicate = %q, want empty", pred)
	}
	if pred := DefaultRoles().OutboxFilter().SQLPredicate(); pred != "" {
		t.Fatalf("all-roles filter predicate = %q, want empty", pred)
	}

	projPred := (RoleSet{Projection: true}).OutboxFilter().SQLPredicate()
	if !strings.HasPrefix(projPred, "NOT ") || !strings.Contains(projPred, "ai.job.v1") || !strings.Contains(projPred, "transfer.job.v1") || !strings.Contains(projPred, "publication-build-create") {
		t.Fatalf("unexpected projection predicate: %q", projPred)
	}

	heavyPred := (RoleSet{Publication: true, Transfer: true, AI: true, Webhook: true, Maintenance: true}).OutboxFilter().SQLPredicate()
	if strings.Contains(heavyPred, "NOT ") || !strings.Contains(heavyPred, "ai.job.v1") || !strings.Contains(heavyPred, "transfer.job.v1") || !strings.Contains(heavyPred, "publication-build-create") {
		t.Fatalf("unexpected heavy predicate: %q", heavyPred)
	}

	pubOnlyPred := (RoleSet{Publication: true}).OutboxFilter().SQLPredicate()
	if strings.Contains(pubOnlyPred, "ai.job.v1") || strings.Contains(pubOnlyPred, "transfer.job.v1") || !strings.Contains(pubOnlyPred, "publication_build") {
		t.Fatalf("unexpected publication-only predicate: %q", pubOnlyPred)
	}
}

func TestWorkerPoolConfigSizingAndTransactionGuard(t *testing.T) {
	allCfg := Config{
		Concurrency:        4,
		AIConcurrency:      4,
		WebhookConcurrency: 4,
		Roles:              DefaultRoles(),
		DBPoolMode:         DBPoolModeSession,
		DBQueryExecMode:    DBQueryExecModeCacheStatement,
	}
	if got := defaultWorkerMaxConns(allCfg); got != 18 {
		t.Fatalf("defaultWorkerMaxConns(all) = %d, want 18", got)
	}
	projCfg := Config{
		Concurrency:             4,
		Roles:                   RoleSet{Projection: true},
		DBPoolMode:              DBPoolModeTransaction,
		DBQueryExecMode:         DBQueryExecModeCacheDescribe,
		DBMinConns:              2,
		DBMaxConnLifetimeJitter: 45 * time.Second,
		DBMaxConnIdleTime:       4 * time.Minute,
		DBHealthCheckPeriod:     30 * time.Second,
	}
	if got := defaultWorkerMaxConns(projCfg); got != 8 {
		t.Fatalf("defaultWorkerMaxConns(projection) = %d, want 8", got)
	}

	poolCfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	poolCfg.ConnConfig.RuntimeParams["statement_timeout"] = "5000"
	if err := applyWorkerPoolConfig(poolCfg, projCfg, 0); err != nil {
		t.Fatalf("applyWorkerPoolConfig(projection/transaction) failed: %v", err)
	}
	if poolCfg.ConnConfig.DefaultQueryExecMode != pgx.QueryExecModeCacheDescribe || poolCfg.MaxConns != 8 || poolCfg.MinConns != 2 ||
		poolCfg.MaxConnLifetimeJitter != 45*time.Second || poolCfg.MaxConnIdleTime != 4*time.Minute || poolCfg.HealthCheckPeriod != 30*time.Second {
		t.Fatalf("unexpected pool config: execMode=%v maxConns=%d minConns=%d jitter=%v idle=%v hc=%v",
			poolCfg.ConnConfig.DefaultQueryExecMode, poolCfg.MaxConns, poolCfg.MinConns,
			poolCfg.MaxConnLifetimeJitter, poolCfg.MaxConnIdleTime, poolCfg.HealthCheckPeriod)
	}
	if _, has := poolCfg.ConnConfig.RuntimeParams["statement_timeout"]; has {
		t.Fatalf("transaction mode must strip statement_timeout runtime param")
	}

	// Healthcheck maxConnsOverride=1 must clamp DBMinConns=2 down to 1.
	hcCfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	if err := applyWorkerPoolConfig(hcCfg, projCfg, 1); err != nil {
		t.Fatalf("applyWorkerPoolConfig(healthcheck override) failed: %v", err)
	}
	if hcCfg.MaxConns != 1 || hcCfg.MinConns != 1 {
		t.Fatalf("healthcheck override (max, min) = (%d, %d), want (1, 1)", hcCfg.MaxConns, hcCfg.MinConns)
	}

	// Malformed DOCFABRIC_DB_MAX_CONNS fallback env must still apply role defaultMax.
	t.Setenv("DOCFABRIC_DB_MAX_CONNS", "not-a-number")
	fallbackCfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	if err := applyWorkerPoolConfig(fallbackCfg, projCfg, 0); err != nil {
		t.Fatalf("applyWorkerPoolConfig(malformed fallback env) failed: %v", err)
	}
	if fallbackCfg.MaxConns != 8 {
		t.Fatalf("MaxConns with malformed fallback env = %d, want 8", fallbackCfg.MaxConns)
	}

	// Zero-value RoleSet normalizes to all roles, so Strings() reports ["all"] and transaction pooling is rejected.
	if !(RoleSet{}).IsZero() || !reflect.DeepEqual((RoleSet{}).Strings(), []string{"all"}) {
		t.Fatalf("zero RoleSet Strings = %v, want [all]", (RoleSet{}).Strings())
	}
	zeroTxCfg := Config{DBPoolMode: DBPoolModeTransaction, DBQueryExecMode: DBQueryExecModeCacheDescribe}
	if err := applyWorkerPoolConfig(poolCfg, zeroTxCfg, 0); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_DB_POOL_MODE=transaction") {
		t.Fatalf("zero-value RoleSet with transaction mode must be rejected, got %v", err)
	}

	invalidModeCfg := Config{Roles: RoleSet{Projection: true}, DBPoolMode: "statement"}
	if err := applyWorkerPoolConfig(poolCfg, invalidModeCfg, 0); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_DB_POOL_MODE") {
		t.Fatalf("invalid DBPoolMode must be rejected, got %v", err)
	}
}

func TestRouteCoreChangeNilHandlersAndBuildOnlyHonestFailure(t *testing.T) {
	nonBuildEvent := Event{
		ID:          "evt-1",
		ProjectID:   "proj-1",
		Type:        CoreChangeEventType,
		AggregateID: "doc-1",
		Payload:     []byte(`{"id":"evt-1","eventType":"core.change.v1","schemaVersion":1,"projectId":"proj-1","operation":"draft-save","change":"update","target":{"kind":"document_working_copy","id":"doc-1","locale":"en"}}`),
	}

	// 1. Projection-only route (build=nil) must run projection handlers cleanly on non-build events.
	adminCalls := 0
	readerCalls := 0
	projOnly := RouteCoreChangeWithChunks(
		nil,
		func(context.Context, Event) error { adminCalls++; return nil },
		func(context.Context, Event) error { readerCalls++; return nil },
		nil,
		nil,
	)
	if err := projOnly(context.Background(), nonBuildEvent); err != nil || adminCalls != 1 || readerCalls != 1 {
		t.Fatalf("projection-only single route = (%v, admin=%d, reader=%d)", err, adminCalls, readerCalls)
	}

	// 2. Build-only route (admin=nil, reader=nil) receiving an unexpected non-build event
	// must invoke build rather than silently acknowledging it.
	buildErr := errors.New("no business consumer for this Core event")
	buildCalled := 0
	buildOnlySingle := RouteCoreChangeWithChunks(
		func(context.Context, Event) error { buildCalled++; return buildErr },
		nil, nil, nil, nil,
	)
	if err := buildOnlySingle(context.Background(), nonBuildEvent); !errors.Is(err, buildErr) || buildCalled != 1 {
		t.Fatalf("build-only single route must fail honestly, got err=%v calls=%d", err, buildCalled)
	}

	buildCalled = 0
	buildOnlyBatch := RouteCoreChangeBatchWithChunks(
		func(context.Context, Event) error { buildCalled++; return buildErr },
		nil, nil, nil, nil,
	)
	errs := buildOnlyBatch(context.Background(), []Event{nonBuildEvent})
	if !errors.Is(errs[nonBuildEvent.ID], buildErr) || buildCalled != 1 {
		t.Fatalf("build-only batch route must fail honestly, got errs=%v calls=%d", errs, buildCalled)
	}
}
