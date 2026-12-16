package core

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
	"github.com/oapi-codegen/nullable"
)

type spyDomainObjectStore struct {
	inTx         atomic.Bool
	mu           sync.Mutex
	objects      map[string][]byte
	puts         int
	deletes      int
	putsDuringTx int
	delsDuringTx int
}

func (s *spyDomainObjectStore) Key(relative string) string { return relative }

func (s *spyDomainObjectStore) Put(_ context.Context, key string, body []byte, _ string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inTx.Load() {
		s.putsDuringTx++
	}
	s.puts++
	if s.objects == nil {
		s.objects = map[string][]byte{}
	}
	s.objects[key] = append([]byte(nil), body...)
	return nil
}

func (s *spyDomainObjectStore) Get(_ context.Context, key string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.objects[key]
	if !ok {
		return nil, errors.New("not found")
	}
	return append([]byte(nil), b...), nil
}

func (s *spyDomainObjectStore) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inTx.Load() {
		s.delsDuringTx++
	}
	s.deletes++
	delete(s.objects, key)
	return nil
}

func TestDomainTxAdvanceLockOrder(t *testing.T) {
	var d DomainTx
	// Ascending canonical lock progression must succeed (including re-entrant same level).
	for _, lvl := range []lockLevel{
		lockLevelOrg, lockLevelOrg, lockLevelProject, lockLevelSpace, lockLevelResource, lockLevelVariant, lockLevelVariant,
	} {
		if err := d.advanceLock(lvl); err != nil {
			t.Fatalf("unexpected error advancing to lock level %d: %v", lvl, err)
		}
	}

	// Any transition from finer lock -> coarser lock must fail with ErrLockOrderViolation.
	cases := []struct {
		name string
		have lockLevel
		want lockLevel
	}{
		{"project->org", lockLevelProject, lockLevelOrg},
		{"space->project", lockLevelSpace, lockLevelProject},
		{"resource->space", lockLevelResource, lockLevelSpace},
		{"variant->resource", lockLevelVariant, lockLevelResource},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tx := DomainTx{locks: txLockLedger{watermark: tc.have}}
			err := tx.advanceLock(tc.want)
			if !errors.Is(err, ErrLockOrderViolation) {
				t.Fatalf("advanceLock(%d -> %d) error = %v, want ErrLockOrderViolation", tc.have, tc.want, err)
			}
		})
	}
}

func TestRunTwoPhaseObjectTxOffTxAndAbortCleanup(t *testing.T) {
	store := &spyDomainObjectStore{}
	exec := newObjectWriteExecutor(store, nil)

	t.Run("success_stages_puts_outside_tx", func(t *testing.T) {
		var pass int
		res, err := runTwoPhaseObjectTx(
			context.Background(),
			exec,
			func(_ string, err error) bool { return err != nil },
			func() (string, error) { return "", errors.New("conflict") },
			func() (string, error) { return "", errors.New("storage") },
			func(dErr *DomainError) (string, error) { return "", dErr },
			func(state *objectWriteState) (string, error) {
				pass++
				store.inTx.Store(true)
				defer store.inTx.Store(false)

				if state.uploaded == nil {
					state.staged = append(state.staged, objectWrite{
						key:       "obj/a",
						mediaType: "image/png",
						body:      []byte("png"),
					})
					return "", errObjectsStaged
				}
				if !state.uploaded["obj/a"] {
					return "", errors.New("expected staged object uploaded before pass 2")
				}
				state.used["obj/a"] = true
				return "ok", nil
			},
		)
		if err != nil || res != "ok" {
			t.Fatalf("runTwoPhaseObjectTx = (%q, %v), want (ok, nil)", res, err)
		}
		if pass != 2 {
			t.Fatalf("passes = %d, want 2", pass)
		}
		if store.puts != 1 || store.putsDuringTx != 0 {
			t.Fatalf("puts=%d putsDuringTx=%d, want 1 and 0", store.puts, store.putsDuringTx)
		}
		if len(store.objects) != 1 {
			t.Fatalf("stored objects = %d, want 1", len(store.objects))
		}
	})

	t.Run("abort_cleans_up_staged_objects_outside_tx", func(t *testing.T) {
		store := &spyDomainObjectStore{}
		exec := newObjectWriteExecutor(store, nil)
		sentinel := errors.New("authoritative abort")

		_, err := runTwoPhaseObjectTx(
			context.Background(),
			exec,
			func(_ string, err error) bool { return err != nil },
			func() (string, error) { return "", errors.New("conflict") },
			func() (string, error) { return "", errors.New("storage") },
			func(dErr *DomainError) (string, error) { return "", dErr },
			func(state *objectWriteState) (string, error) {
				store.inTx.Store(true)
				defer store.inTx.Store(false)

				if state.uploaded == nil {
					state.staged = append(state.staged, objectWrite{
						key:       "obj/aborted",
						mediaType: "image/png",
						body:      []byte("png"),
					})
					return "", errObjectsStaged
				}
				return "", sentinel
			},
		)
		if !errors.Is(err, sentinel) {
			t.Fatalf("err = %v, want %v", err, sentinel)
		}
		if store.puts != 1 || store.putsDuringTx != 0 {
			t.Fatalf("puts=%d putsDuringTx=%d, want 1 and 0", store.puts, store.putsDuringTx)
		}
		if store.deletes != 1 || store.delsDuringTx != 0 {
			t.Fatalf("deletes=%d delsDuringTx=%d, want 1 and 0", store.deletes, store.delsDuringTx)
		}
		if len(store.objects) != 0 {
			t.Fatalf("expected aborted upload to be deleted, remaining=%v", store.objects)
		}
	})

	t.Run("discard_fail_closed_and_independent_ctx", func(t *testing.T) {
		store := &spyDomainObjectStore{
			objects: map[string][]byte{"obj/kept": []byte("ok")},
		}
		canceledCtx, cancel := context.WithCancel(context.Background())
		cancel()

		var sawHealthyCtx bool
		execFail := &objectWriteExecutor{
			storage: store,
			refFn: func(ctx context.Context, _ string) (bool, error) {
				sawHealthyCtx = ctx.Err() == nil
				return false, errors.New("db temporarily unavailable")
			},
		}
		execFail.discardObjects(canceledCtx, []objectWrite{{key: "obj/kept"}}, true)
		if !sawHealthyCtx {
			t.Fatal("objectReferenced reused canceled request context")
		}
		if store.deletes != 0 || len(store.objects) != 1 {
			t.Fatalf("expected fail-closed preservation on DB error, deletes=%d remaining=%v", store.deletes, store.objects)
		}

		execUnref := &objectWriteExecutor{
			storage: store,
			refFn: func(context.Context, string) (bool, error) {
				return false, nil
			},
		}
		execUnref.discardObjects(canceledCtx, []objectWrite{{key: "obj/kept"}}, true)
		if store.deletes != 1 || len(store.objects) != 0 {
			t.Fatalf("expected unreferenced object to be deleted, deletes=%d remaining=%v", store.deletes, store.objects)
		}
	})
}

func TestDomainErrorAdapterLosslessParity(t *testing.T) {
	t.Run("not_found", func(t *testing.T) {
		dErr := domainProblem("NOT_FOUND")
		rest := domainErrToProjectResponse(dErr)
		if rest.status != http.StatusNotFound {
			t.Fatalf("REST status = %d, want 404", rest.status)
		}
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrNotFound {
			t.Fatalf("MCP code = %s, want %s", tool.Code, mcp.ToolErrNotFound)
		}
	})

	t.Run("archived", func(t *testing.T) {
		dErr := domainProblem("ARCHIVED")
		rest := domainErrToProjectResponse(dErr)
		if rest.status != http.StatusConflict {
			t.Fatalf("REST status = %d, want 409", rest.status)
		}
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrArchived {
			t.Fatalf("MCP code = %s, want %s", tool.Code, mcp.ToolErrArchived)
		}
	})

	t.Run("read_only_token", func(t *testing.T) {
		dErr := domainReadOnlyToken()
		rest := domainErrToProjectResponse(dErr)
		if rest.status != http.StatusForbidden {
			t.Fatalf("REST status = %d, want 403", rest.status)
		}
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrTokenScopeReadOnly {
			t.Fatalf("MCP code = %s, want %s", tool.Code, mcp.ToolErrTokenScopeReadOnly)
		}
	})

	t.Run("lossy_overwrite", func(t *testing.T) {
		dErr := domainLossyOverwrite([]string{"callout", "mermaid"})
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrLossyOverwrite || !tool.Retryable {
			t.Fatalf("tool error = %+v", tool)
		}
		details, ok := tool.Details.(map[string]any)
		if !ok || !reflect.DeepEqual(details["lossyBlocks"], []string{"callout", "mermaid"}) {
			t.Fatalf("lossy details = %+v", tool.Details)
		}
	})

	t.Run("precondition_failed", func(t *testing.T) {
		dErr := domainPreconditionFailed("stale tag", `"v9"`)
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrPreconditionFailed || !tool.Retryable {
			t.Fatalf("tool error = %+v", tool)
		}
		details, ok := tool.Details.(map[string]any)
		if !ok || details["currentEtag"] != `"v9"` {
			t.Fatalf("precondition details = %+v", tool.Details)
		}
	})

	t.Run("mention_forbidden", func(t *testing.T) {
		dErr := domainMentionForbidden([]string{"u_1", "u_2"})
		rest := domainErrToProjectResponse(dErr)
		if rest.status != http.StatusUnprocessableEntity {
			t.Fatalf("REST status = %d, want 422", rest.status)
		}
		body := rest.body.(map[string]any)
		if body["code"] != "ANNOTATION_MENTION_FORBIDDEN" || !reflect.DeepEqual(body["forbiddenUserIds"], []string{"u_1", "u_2"}) {
			t.Fatalf("REST mention body = %+v", body)
		}
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrForbidden {
			t.Fatalf("MCP code = %s, want %s", tool.Code, mcp.ToolErrForbidden)
		}
		details := tool.Details.(map[string]any)
		if details["reason"] != "ANNOTATION_MENTION_FORBIDDEN" || !reflect.DeepEqual(details["forbiddenUserIds"], []string{"u_1", "u_2"}) {
			t.Fatalf("MCP mention details = %+v", details)
		}
	})

	t.Run("document_and_faq_conflict", func(t *testing.T) {
		docErr := &DomainError{
			Status: http.StatusConflict,
			DocumentConflict: &DocumentConflictDetail{
				Status:                   http.StatusConflict,
				Comparable:               false,
				ExpectedApprovedRevision: nullable.NewNullNullable[coreapi.NullableRevisionNumber](),
				LatestWorkingCopy: coreapi.WorkingCopy{
					DocumentId:         "d_1",
					Locale:             "en",
					WorkingCopyVersion: "wc_42",
				},
				ApprovedBase: nullable.NewNullNullable[coreapi.Revision](),
			},
		}
		restDoc := domainErrToProjectResponse(docErr)
		if restDoc.status != http.StatusConflict {
			t.Fatalf("doc REST status = %d, want 409", restDoc.status)
		}
		if _, ok := restDoc.body.(coreapi.DocumentConflict); !ok {
			t.Fatalf("expected coreapi.DocumentConflict, got %T", restDoc.body)
		}
		toolDoc := domainErrToToolError(docErr)
		if toolDoc.Code != mcp.ToolErrPreconditionFailed || toolDoc.Details.(map[string]any)["currentEtag"] != `"wc_42"` {
			t.Fatalf("doc tool error = %+v", toolDoc)
		}

		faqErr := &DomainError{
			Status: http.StatusPreconditionFailed,
			FaqConflict: &FaqConflictDetail{
				Status:                   http.StatusPreconditionFailed,
				Comparable:               true,
				ExpectedApprovedRevision: nullable.NewNullNullable[coreapi.NullableRevisionNumber](),
				LatestWorkingCopy: coreapi.FaqWorkingCopy{
					FaqId:              "faq_1",
					Locale:             "en",
					WorkingCopyVersion: "fwc_7",
				},
				ApprovedBase: nullable.NewNullNullable[coreapi.FaqRevision](),
			},
		}
		restFaq := domainErrToProjectResponse(faqErr)
		if restFaq.status != http.StatusPreconditionFailed {
			t.Fatalf("faq REST status = %d, want 412", restFaq.status)
		}
		if _, ok := restFaq.body.(coreapi.FaqConflict); !ok {
			t.Fatalf("expected coreapi.FaqConflict, got %T", restFaq.body)
		}
		toolFaq := domainErrToToolError(faqErr)
		if toolFaq.Code != mcp.ToolErrPreconditionFailed || toolFaq.Details.(map[string]any)["currentEtag"] != `"fwc_7"` {
			t.Fatalf("faq tool error = %+v", toolFaq)
		}
	})

	t.Run("field_violation", func(t *testing.T) {
		dErr := domainValidation("/title", "invalid", "title is required")
		rest := domainErrToProjectResponse(dErr)
		if rest.status != http.StatusUnprocessableEntity {
			t.Fatalf("REST status = %d, want 422", rest.status)
		}
		errs := rest.body.(map[string]any)["errors"].([]map[string]string)
		if len(errs) != 1 || errs[0]["pointer"] != "/title" || errs[0]["code"] != "invalid" {
			t.Fatalf("REST field errors = %+v", errs)
		}
		tool := domainErrToToolError(dErr)
		if tool.Code != mcp.ToolErrValidationFailed || tool.Message != "title is required" {
			t.Fatalf("MCP field error = %+v", tool)
		}
		toolErrs := tool.Details.(map[string]any)["errors"].([]map[string]string)
		if len(toolErrs) != 1 || toolErrs[0]["pointer"] != "/title" || toolErrs[0]["code"] != "invalid" {
			t.Fatalf("MCP field details = %+v", toolErrs)
		}
	})

	t.Run("unauthenticated_rate_limited_unavailable_and_internal", func(t *testing.T) {
		unauth := domainProblem("UNAUTHENTICATED")
		if tool := domainErrToToolError(unauth); tool.Code != mcp.ToolErrNotFound {
			t.Fatalf("401 MCP code = %s, want %s", tool.Code, mcp.ToolErrNotFound)
		}

		limited := &DomainError{Status: http.StatusTooManyRequests, Code: "RATE_LIMITED", Title: "Too many requests"}
		if tool := domainErrToToolError(limited); tool.Code != mcp.ToolErrRateLimited || !tool.Retryable {
			t.Fatalf("429 tool error = %+v", tool)
		}

		storageDown := domainProblem("STORAGE_UNAVAILABLE")
		toolStorage := domainErrToToolError(storageDown)
		if toolStorage.Code != mcp.ToolErrSearchUnavailable || !toolStorage.Retryable {
			t.Fatalf("503 storage tool error = %+v", toolStorage)
		}
		if details, ok := toolStorage.Details.(map[string]any); !ok || details["reason"] != "STORAGE_UNAVAILABLE" {
			t.Fatalf("503 storage details = %+v, want reason=STORAGE_UNAVAILABLE", toolStorage.Details)
		}

		internal := domainProblem("INTERNAL_ERROR")
		_, err := mapDomainResultToTool(nil, internal)
		var toolErr *mcp.ToolError
		if err == nil || errors.As(err, &toolErr) {
			t.Fatalf("500 mapDomainResultToTool converted internal error to ToolError: %v", err)
		}
	})
}
