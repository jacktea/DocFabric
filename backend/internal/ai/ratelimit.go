package ai

import (
	"sync"
	"time"
)

const (
	defaultWindowDuration = time.Minute
	maxBucketEntries      = 8192
)

// RateLimitDecision describes the outcome of a sliding-window admission check.
type RateLimitDecision struct {
	Allowed    bool
	Limit      int
	Remaining  int
	RetryAfter time.Duration
	ResetAt    time.Time
}

// SlidingWindowLimiter enforces per-key requests-per-minute (RPM) quotas using
// a precise timestamp ring per key. Safe for concurrent use across HTTP handlers.
type SlidingWindowLimiter struct {
	mu      sync.Mutex
	window  time.Duration
	now     func() time.Time
	buckets map[string][]time.Time
	ops     uint64
}

// NewSlidingWindowLimiter creates a 1-minute sliding window limiter.
func NewSlidingWindowLimiter() *SlidingWindowLimiter {
	return &SlidingWindowLimiter{
		window:  defaultWindowDuration,
		now:     func() time.Time { return time.Now().UTC() },
		buckets: make(map[string][]time.Time),
	}
}

// WithClock overrides the clock for deterministic unit tests.
func (l *SlidingWindowLimiter) WithClock(now func() time.Time) *SlidingWindowLimiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now != nil {
		l.now = now
	}
	return l
}

// Allow checks and consumes 1 token from key's sliding window under limitRPM.
// If limitRPM <= 0, the limiter treats it as 1 to fail closed.
func (l *SlidingWindowLimiter) Allow(key string, limitRPM int) RateLimitDecision {
	if limitRPM <= 0 {
		limitRPM = 1
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now().UTC()
	cutoff := now.Add(-l.window)

	l.ops++
	if l.ops%256 == 0 || len(l.buckets) > maxBucketEntries {
		l.evictExpiredLocked(cutoff)
	}

	entries := l.buckets[key]
	pruned := entries[:0]
	for _, ts := range entries {
		if ts.After(cutoff) {
			pruned = append(pruned, ts)
		}
	}

	if len(pruned) >= limitRPM {
		l.buckets[key] = pruned
		oldest := pruned[0]
		resetAt := oldest.Add(l.window)
		retryAfter := resetAt.Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return RateLimitDecision{
			Allowed:    false,
			Limit:      limitRPM,
			Remaining:  0,
			RetryAfter: retryAfter,
			ResetAt:    resetAt,
		}
	}

	pruned = append(pruned, now)
	l.buckets[key] = pruned
	resetAt := pruned[0].Add(l.window)
	return RateLimitDecision{
		Allowed:   true,
		Limit:     limitRPM,
		Remaining: limitRPM - len(pruned),
		ResetAt:   resetAt,
	}
}

func (l *SlidingWindowLimiter) evictExpiredLocked(cutoff time.Time) {
	for k, entries := range l.buckets {
		if len(entries) == 0 || !entries[len(entries)-1].After(cutoff) {
			delete(l.buckets, k)
		}
	}
}
