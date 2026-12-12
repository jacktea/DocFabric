package ai

import (
	"container/list"
	"sync"
	"time"
)

const (
	defaultWindowDuration = time.Minute
	maxBucketEntries      = 8192
	tailEvictProbeLimit   = 8
)

// RateLimitDecision describes the outcome of a sliding-window admission check.
type RateLimitDecision struct {
	Allowed    bool
	Limit      int
	Remaining  int
	RetryAfter time.Duration
	ResetAt    time.Time
}

type bucketEntry struct {
	key        string
	timestamps []time.Time
	lastSeen   time.Time
}

// SlidingWindowLimiter enforces per-key requests-per-minute (RPM) quotas using
// a bounded-capacity LRU map with O(1) amortized eviction. Safe for concurrent use.
type SlidingWindowLimiter struct {
	mu         sync.Mutex
	window     time.Duration
	maxEntries int
	now        func() time.Time
	buckets    map[string]*list.Element
	lru        *list.List
}

// NewSlidingWindowLimiter creates a 1-minute sliding window limiter with bounded capacity.
func NewSlidingWindowLimiter() *SlidingWindowLimiter {
	return &SlidingWindowLimiter{
		window:     defaultWindowDuration,
		maxEntries: maxBucketEntries,
		now:        func() time.Time { return time.Now().UTC() },
		buckets:    make(map[string]*list.Element),
		lru:        list.New(),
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

// WithMaxEntries overrides the hard capacity cap (defaults to 8192).
func (l *SlidingWindowLimiter) WithMaxEntries(maxEntries int) *SlidingWindowLimiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	if maxEntries < 1 {
		maxEntries = 1
	}
	l.maxEntries = maxEntries
	for len(l.buckets) > l.maxEntries {
		l.evictBackLocked()
	}
	return l
}

// Len returns the current number of tracked buckets.
func (l *SlidingWindowLimiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

// Allow checks and consumes 1 token from key's sliding window under limitRPM.
// If limitRPM <= 0, the limiter treats it as 1 to fail closed.
func (l *SlidingWindowLimiter) Allow(key string, limitRPM int) RateLimitDecision {
	if limitRPM <= 0 {
		limitRPM = 1
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.maxEntries < 1 {
		l.maxEntries = maxBucketEntries
	}
	if l.buckets == nil {
		l.buckets = make(map[string]*list.Element)
	}
	if l.lru == nil {
		l.lru = list.New()
	}

	now := l.now().UTC()
	cutoff := now.Add(-l.window)

	l.evictExpiredTailLocked(cutoff)

	var elem *list.Element
	var entry *bucketEntry
	if existing, ok := l.buckets[key]; ok {
		elem = existing
		entry = elem.Value.(*bucketEntry)
		l.lru.MoveToFront(elem)
	} else {
		for len(l.buckets) >= l.maxEntries {
			l.evictBackLocked()
		}
		entry = &bucketEntry{key: key}
		elem = l.lru.PushFront(entry)
		l.buckets[key] = elem
	}
	entry.lastSeen = now

	pruned := entry.timestamps[:0]
	for _, ts := range entry.timestamps {
		if ts.After(cutoff) {
			pruned = append(pruned, ts)
		}
	}

	if len(pruned) >= limitRPM {
		entry.timestamps = pruned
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
	entry.timestamps = pruned
	resetAt := pruned[0].Add(l.window)
	return RateLimitDecision{
		Allowed:   true,
		Limit:     limitRPM,
		Remaining: limitRPM - len(pruned),
		ResetAt:   resetAt,
	}
}

func (l *SlidingWindowLimiter) evictExpiredTailLocked(cutoff time.Time) {
	for i := 0; i < tailEvictProbeLimit; i++ {
		back := l.lru.Back()
		if back == nil {
			return
		}
		entry := back.Value.(*bucketEntry)
		if entry.lastSeen.After(cutoff) {
			return
		}
		l.lru.Remove(back)
		delete(l.buckets, entry.key)
	}
}

func (l *SlidingWindowLimiter) evictBackLocked() {
	back := l.lru.Back()
	if back == nil {
		return
	}
	entry := back.Value.(*bucketEntry)
	l.lru.Remove(back)
	delete(l.buckets, entry.key)
}
