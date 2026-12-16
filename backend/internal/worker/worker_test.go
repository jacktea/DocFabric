package worker

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestNextBackoffDoublesPerEarlierFailure(t *testing.T) {
	base := 100 * time.Millisecond
	cases := []struct {
		attempts int
		want     time.Duration
	}{
		{attempts: 1, want: base},
		{attempts: 2, want: 200 * time.Millisecond},
		{attempts: 3, want: 400 * time.Millisecond},
		{attempts: 5, want: 1600 * time.Millisecond},
	}
	for _, tc := range cases {
		if got := NextBackoff(base, tc.attempts); got != tc.want {
			t.Fatalf("NextBackoff(attempts=%d) = %s, want %s", tc.attempts, got, tc.want)
		}
	}
}

func TestNextBackoffGuards(t *testing.T) {
	base := time.Second
	if got := NextBackoff(base, 0); got != base {
		t.Fatalf("attempts=0 must fall back to the base, got %s", got)
	}
	if got := NextBackoff(base, 100); got != base<<16 {
		t.Fatalf("attempts=100 must cap the shift, got %s", got)
	}
	if got := NextBackoff(base, 17); got <= 0 {
		t.Fatalf("capped shift must stay positive, got %s", got)
	}
}

func TestErrorMessageTruncatesOnRuneBoundary(t *testing.T) {
	short := errors.New("no handler registered for event type \"docfabric.unknown\"")
	if got := errorMessage(short); got != short.Error() {
		t.Fatalf("short message changed: %q", got)
	}
	// Multi-byte runes: cutting bytes could split one and break UTF-8 text.
	long := errors.New(strings.Repeat("事件", maxLastErrorRunes))
	got := errorMessage(long)
	if runeCount := len([]rune(got)); runeCount != maxLastErrorRunes {
		t.Fatalf("truncated message has %d runes, want %d", runeCount, maxLastErrorRunes)
	}
	if !strings.HasSuffix(got, "事件") {
		t.Fatalf("truncation split a rune: %q", got[len(got)-8:])
	}
}

func TestProbeEventTypeIsNotABusinessType(t *testing.T) {
	// The skeleton's single completable type is the probe; everything else
	// fails with a diagnosable no-handler error in ProcessOne.
	if ProbeEventType != "outbox.probe" {
		t.Fatalf("probe event type renamed: %q", ProbeEventType)
	}
}

func TestJitteredPollIntervalStaysWithinBounds(t *testing.T) {
	if got := jitteredPollInterval(10 * time.Millisecond); got != 10*time.Millisecond {
		t.Fatalf("sub-50ms interval should not be jittered: got %s", got)
	}
	base := 1 * time.Second
	minWant := 850 * time.Millisecond
	maxWant := 1150 * time.Millisecond
	for i := 0; i < 64; i++ {
		got := jitteredPollInterval(base)
		if got < minWant || got > maxWant {
			t.Fatalf("jitteredPollInterval(%s) = %s outside [%s, %s]", base, got, minWant, maxWant)
		}
	}
}

type fakeWorkerRow struct {
	scanFn func(dest ...any) error
}

func (r fakeWorkerRow) Scan(dest ...any) error { return r.scanFn(dest...) }

type fakeWorkerTx struct {
	pgx.Tx
	pool   *fakeWorkerPool
	id     int
	closed bool
}

func (tx *fakeWorkerTx) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	return fakeWorkerRow{scanFn: func(dest ...any) error {
		if strings.Contains(sql, "UPDATE outbox_events") && strings.Contains(sql, "RETURNING attempts") {
			tx.pool.execSQLs = append(tx.pool.execSQLs, sql)
			attempts := int(tx.pool.failAttempts.Add(1))
			*(dest[0].(*int)) = attempts
			return nil
		}
		if !strings.Contains(sql, "FROM outbox_events") {
			return pgx.ErrNoRows
		}
		now := time.Now()
		*(dest[0].(*string)) = "evt_split_1"
		*(dest[1].(*string)) = "prj_1"
		*(dest[2].(*string)) = ProbeEventType
		*(dest[3].(*string)) = "agg_1"
		*(dest[4].(*[]byte)) = []byte(`{}`)
		*(dest[5].(*time.Time)) = now
		*(dest[6].(*time.Time)) = now
		*(dest[7].(*int)) = 0
		return nil
	}}
}

func (tx *fakeWorkerTx) Exec(_ context.Context, sql string, _ ...any) (pgconn.CommandTag, error) {
	tx.pool.execSQLs = append(tx.pool.execSQLs, sql)
	return pgconn.NewCommandTag("UPDATE 1"), nil
}

func (tx *fakeWorkerTx) Commit(_ context.Context) error {
	if !tx.closed {
		tx.closed = true
		tx.pool.openTxs.Add(-1)
		tx.pool.commits++
		tx.pool.committedTxs = append(tx.pool.committedTxs, tx.id)
	}
	return nil
}

func (tx *fakeWorkerTx) Rollback(_ context.Context) error {
	if !tx.closed {
		tx.closed = true
		tx.pool.openTxs.Add(-1)
		tx.pool.rolledBackTxs = append(tx.pool.rolledBackTxs, tx.id)
	}
	return nil
}

type fakeWorkerPool struct {
	openTxs       atomic.Int32
	txSeq         atomic.Int32
	failAttempts  atomic.Int32
	commits       int
	committedTxs  []int
	rolledBackTxs []int
	execSQLs      []string
}

func (p *fakeWorkerPool) Begin(_ context.Context) (pgx.Tx, error) {
	p.openTxs.Add(1)
	return &fakeWorkerTx{pool: p, id: int(p.txSeq.Add(1))}, nil
}

func (p *fakeWorkerPool) Close() {}

func TestWorkerProcessOneSplitsClaimAndOutcomeTransactions(t *testing.T) {
	pool := &fakeWorkerPool{}
	var openDuringHandler int32 = -1
	w := New(pool, Config{
		MaxAttempts:  3,
		RetryBackoff: time.Second,
		PollInterval: 10 * time.Millisecond,
	}, NewLogger("error"), map[string]Handler{
		ProbeEventType: func(_ context.Context, _ Event) error {
			openDuringHandler = pool.openTxs.Load()
			return nil
		},
	})

	claimed, err := w.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	if openDuringHandler != 0 {
		t.Fatalf("expected 0 open transactions during handler execution, got %d", openDuringHandler)
	}
	if pool.commits != 2 {
		t.Fatalf("expected 2 separate committed transactions (claim + outcome), got %d", pool.commits)
	}
	if len(pool.execSQLs) < 2 || !strings.Contains(pool.execSQLs[0], "available_at = clock_timestamp()") ||
		!strings.Contains(pool.execSQLs[1], "processed_at = clock_timestamp()") {
		t.Fatalf("unexpected SQL sequence across split transactions: %v", pool.execSQLs)
	}

	// Verify shutdown cancellation releases the lease instead of counting an attempt.
	cancelPool := &fakeWorkerPool{}
	ctx, cancel := context.WithCancel(context.Background())
	cw := New(cancelPool, Config{MaxAttempts: 3, RetryBackoff: time.Second}, NewLogger("error"), map[string]Handler{
		ProbeEventType: func(_ context.Context, _ Event) error {
			cancel()
			return ctx.Err()
		},
	})
	claimed, err = cw.ProcessOne(ctx)
	if err != nil || claimed {
		t.Fatalf("expected clean cancellation release (claimed=false, err=nil), got claimed=%v err=%v", claimed, err)
	}
	if len(cancelPool.execSQLs) < 2 || !strings.Contains(cancelPool.execSQLs[1], "available_at = clock_timestamp()") ||
		strings.Contains(cancelPool.execSQLs[1], "attempts = attempts + 1") {
		t.Fatalf("expected cancellation to release lease without burning attempts, SQL=%v", cancelPool.execSQLs)
	}
}

func TestNextIdlePollDelayBacksOffAndCaps(t *testing.T) {
	base := time.Second
	expected := []time.Duration{
		1 * time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second,
		16 * time.Second, 30 * time.Second, 30 * time.Second,
	}
	for streak, want := range expected {
		if got := nextIdlePollDelay(base, streak); got != want {
			t.Fatalf("streak %d delay = %s, want %s", streak, got, want)
		}
	}
}
