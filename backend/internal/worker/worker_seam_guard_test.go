package worker

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestWorkerNoDirectCoreTableWrites(t *testing.T) {
	forbiddenSQL := regexp.MustCompile(`(?is)\b(?:insert\s+into|update\s+|delete\s+from)\s+(?:public\.)?(documents|document_variants|document_working_copies|document_revisions|space_nodes|spaces|projects|organizations|publication_build_artifacts|sites|site_activation_heads|publication_activations|publications|faqs|faq_variants|faq_working_copies|snippets|snippet_working_copies|api_definitions)\b`)

	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read worker dir: %v", err)
	}
	fset := token.NewFileSet()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, filepath.Clean(name), nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			lit, ok := n.(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				return true
			}
			text, err := strconv.Unquote(lit.Value)
			if err != nil {
				return true
			}
			if m := forbiddenSQL.FindString(text); m != "" {
				pos := fset.Position(lit.Pos())
				t.Errorf("%s:%d executes direct SQL DML on Core-owned table (%q); route Core writes through core package committers", pos.Filename, pos.Line, m)
			}
			return true
		})
	}
}

func TestWorkerLoopNoHardcodedDeadLetterFinalizers(t *testing.T) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "worker.go", nil, 0)
	if err != nil {
		t.Fatalf("parse worker.go: %v", err)
	}
	forbidden := map[string]bool{
		"finishDeadBuild":    true,
		"finishDeadAIJob":    true,
		"DeadBuildFinalizer": true,
		"DeadAIJobFinalizer": true,
	}
	ast.Inspect(file, func(n ast.Node) bool {
		ident, ok := n.(*ast.Ident)
		if !ok {
			return true
		}
		if forbidden[ident.Name] {
			pos := fset.Position(ident.Pos())
			t.Errorf("%s:%d references hardcoded dead-letter finalizer %q; register via Worker.WithDeadLetter", pos.Filename, pos.Line, ident.Name)
		}
		return true
	})
}

func TestWorkerWithDeadLetterRunsHooks(t *testing.T) {
	// Below MaxAttempts: registered dead-letter hooks must not run.
	retryPool := &fakeWorkerPool{}
	var retryHookCalls int
	retryWorker := New(retryPool, Config{
		MaxAttempts:  2,
		RetryBackoff: time.Millisecond,
	}, NewLogger("error"), map[string]Handler{
		ProbeEventType: func(context.Context, Event) error {
			return errors.New("boom")
		},
	}).WithDeadLetter(func(context.Context, pgx.Tx, Event) error {
		retryHookCalls++
		return nil
	})

	claimed, err := retryWorker.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("retry ProcessOne = (%v, %v), want (true, nil)", claimed, err)
	}
	if retryHookCalls != 0 {
		t.Fatalf("dead-letter hooks ran on attempt 1 of 2: count=%d", retryHookCalls)
	}

	// Nil hooks must be ignored without panicking, and every non-nil hook runs inside the record tx.
	deadPool := &fakeWorkerPool{}
	var hookEvents []string
	deadWorker := New(deadPool, Config{
		MaxAttempts:  1,
		RetryBackoff: time.Millisecond,
	}, NewLogger("error"), map[string]Handler{
		ProbeEventType: func(context.Context, Event) error {
			return errors.New("boom")
		},
	}).WithDeadLetter(
		nil,
		func(_ context.Context, _ pgx.Tx, event Event) error {
			hookEvents = append(hookEvents, "h1:"+event.ID)
			return nil
		},
		nil,
		func(_ context.Context, _ pgx.Tx, event Event) error {
			hookEvents = append(hookEvents, "h2:"+event.ID)
			return nil
		},
	)

	claimed, err = deadWorker.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("dead-letter ProcessOne = (%v, %v), want (true, nil)", claimed, err)
	}
	if len(hookEvents) != 2 || hookEvents[0] != "h1:evt_split_1" || hookEvents[1] != "h2:evt_split_1" {
		t.Fatalf("dead-letter hooks = %v, want [h1:evt_split_1 h2:evt_split_1]", hookEvents)
	}
	if deadPool.commits != 2 {
		t.Fatalf("expected 2 commits (claim + record+dead-letter), got %d", deadPool.commits)
	}

	// Hook error must roll back recordTx, skip subsequent hooks, wrap the error, and release the lease.
	errPool := &fakeWorkerPool{}
	hookBoom := errors.New("dead-letter write failed")
	secondCalled := false
	errWorker := New(errPool, Config{
		MaxAttempts:  1,
		RetryBackoff: time.Millisecond,
	}, NewLogger("error"), map[string]Handler{
		ProbeEventType: func(context.Context, Event) error {
			return errors.New("boom")
		},
	}).WithDeadLetter(
		func(context.Context, pgx.Tx, Event) error {
			return hookBoom
		},
		func(context.Context, pgx.Tx, Event) error {
			secondCalled = true
			return nil
		},
	)

	claimed, err = errWorker.ProcessOne(context.Background())
	if claimed || !errors.Is(err, hookBoom) {
		t.Fatalf("dead-letter hook error ProcessOne = (%v, %v), want (false, wrapping %v)", claimed, err, hookBoom)
	}
	if secondCalled {
		t.Fatal("second dead-letter hook ran after earlier hook failed")
	}
	if errPool.openTxs.Load() != 0 {
		t.Fatalf("leaked open txs after dead-letter hook error: %d", errPool.openTxs.Load())
	}
	// Tx 1 = claim (committed), Tx 2 = recordTx (rolled back), Tx 3 = releaseLeaseBestEffort (committed).
	if len(errPool.committedTxs) != 2 || errPool.committedTxs[0] != 1 || errPool.committedTxs[1] != 3 {
		t.Fatalf("committedTxs = %v, want [1 3] (record tx 2 must roll back)", errPool.committedTxs)
	}
	if len(errPool.rolledBackTxs) != 1 || errPool.rolledBackTxs[0] != 2 {
		t.Fatalf("rolledBackTxs = %v, want [2]", errPool.rolledBackTxs)
	}
	lastSQL := errPool.execSQLs[len(errPool.execSQLs)-1]
	if !strings.Contains(lastSQL, "available_at = clock_timestamp()") || strings.Contains(lastSQL, "attempts = attempts + 1") {
		t.Fatalf("expected ReleaseLease after rollback, lastSQL=%q", lastSQL)
	}
}
