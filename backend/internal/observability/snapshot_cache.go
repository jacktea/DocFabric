package observability

import (
	"context"
	"sync"
	"time"
)

// SnapshotCache is a tiny TTL cache for DB-backed scrape snapshots. It
// serializes fetches so concurrent scrapes share one short read-only query
// round, keeping scrape frequency from amplifying database load. Both values
// and fetch errors are cached for the TTL window so an unhealthy database is
// not hammered by every Prometheus scrape.
type SnapshotCache[T any] struct {
	mu        sync.Mutex
	ttl       time.Duration
	now       func() time.Time
	valid     bool
	expiresAt time.Time
	value     T
	err       error
	fetches   int
}

// NewSnapshotCache creates a snapshot cache with the given TTL. A non-positive
// TTL falls back to DefaultMetricsDBCacheTTL.
func NewSnapshotCache[T any](ttl time.Duration) *SnapshotCache[T] {
	if ttl <= 0 {
		ttl = DefaultMetricsDBCacheTTL
	}
	return &SnapshotCache[T]{ttl: ttl, now: time.Now}
}

// SetClock overrides the clock (tests only).
func (c *SnapshotCache[T]) SetClock(now func() time.Time) *SnapshotCache[T] {
	if now != nil {
		c.mu.Lock()
		c.now = now
		c.mu.Unlock()
	}
	return c
}

// TTL returns the configured cache window.
func (c *SnapshotCache[T]) TTL() time.Duration {
	if c == nil {
		return 0
	}
	return c.ttl
}

// Fetches returns how many times the underlying fetcher actually ran.
func (c *SnapshotCache[T]) Fetches() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fetches
}

// Invalidate forces the next Get to re-query the database.
func (c *SnapshotCache[T]) Invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.valid = false
	c.mu.Unlock()
}

// Get returns the cached snapshot when it is still fresh, otherwise calls
// fetch once and caches the result (including a non-nil error) for TTL.
func (c *SnapshotCache[T]) Get(ctx context.Context, fetch func(context.Context) (T, error)) (T, bool, error) {
	var zero T
	if c == nil {
		if fetch == nil {
			return zero, false, nil
		}
		value, err := fetch(ctx)
		return value, false, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if c.valid && now.Before(c.expiresAt) {
		return c.value, true, c.err
	}
	if fetch == nil {
		return zero, false, nil
	}
	value, err := fetch(ctx)
	c.fetches++
	c.value = value
	c.err = err
	c.valid = true
	c.expiresAt = now.Add(c.ttl)
	return value, false, err
}
